/**
 * POST /api/voice/add { key, text } — voice add from a Siri Shortcut (or any HTTP shortcut app).
 *
 * `key` is a member's voice key, "<householdId>.<uid>.<secret>", made in Stocked's settings. Only its SHA-256 is
 * saved (voiceKeys/{hash}); Cloudflare Access lets this one path through, so the key is the only check: it must
 * be this household's and match a saved hash for that member. Answers in plain text, so the Shortcut can speak it.
 *
 * Repeats are skipped: the app keeps voiceOpen/{hash} listing what's on the Grocery list, read first here, and
 * each voice add appends its name there in the same write.
 */
import { normalizeName } from "../../src/shared/models/text";
import {
  parseSpoken,
  splitDuplicates,
  spokenReply,
} from "../../src/features/list/models/voice";

import type { HubCall } from "./index";
import type { Store } from "./store";
import type { Op } from "../../src/shared/services/db/model";

const KEY_RE = /^([\w-]{1,64})\.([\w-]{1,128})\.([\w-]{32,100})$/;

const WINDOW_MS = 10 * 60_000;
const LIMIT = 30;
const addsAt = new Map<string, number[]>();

export function resetVoiceLimits() {
  addsAt.clear();
}

const keyGone = () =>
  text(
    403,
    "That voice key doesn’t work anymore. Make a new one in Stocked’s settings.",
  );

function text(status: number, body: string) {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(15));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "A")
    .replace(/\//g, "B")
    .replace(/=+$/, "");
}

async function readBody(
  request: Request,
): Promise<{ key: string; text: string } | null> {
  const type = request.headers.get("Content-Type") ?? "";
  try {
    if (type.includes("application/json")) {
      const b = (await request.json()) as Record<string, unknown>;
      return { key: String(b.key ?? ""), text: String(b.text ?? "") };
    }
    const form = new URLSearchParams(await request.text());
    return { key: form.get("key") ?? "", text: form.get("text") ?? "" };
  } catch {
    return null;
  }
}

export async function handleVoiceAdd(
  request: Request,
  householdId: string,
  store: Store,
  hub: HubCall,
  now = Date.now(),
): Promise<Response> {
  const body = await readBody(request);
  if (!body)
    return text(400, 'Send JSON like {"key": "…", "text": "milk and eggs"}.');
  const m = KEY_RE.exec(body.key.trim());
  if (!m)
    return text(
      401,
      "That voice key isn’t right. Copy it again from Stocked’s settings.",
    );
  const [key, hid, uid] = m;
  if (hid !== householdId) return keyGone();

  const recent = (addsAt.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= LIMIT)
    return text(429, "That’s a lot of adds. Try again in a few minutes.");
  recent.push(now);
  addsAt.set(key, recent);

  const hh = `households/${hid}`;
  const hash = await sha256Hex(key);
  const keyPath = `${hh}/voiceKeys/${hash}`;
  const openPath = `${hh}/voiceOpen/${hash}`;
  const docs = await store.get([keyPath, openPath]);
  const saved = docs.get(keyPath)?.data;
  if (!saved || saved.uid !== uid) return keyGone();

  const spoken = parseSpoken(body.text.slice(0, 500));
  if (!spoken.length) return text(400, spokenReply([], []));

  // What's already on the list. Missing (no app has written it yet) means: add everything.
  const names = docs.get(openPath)?.data?.names;
  const onList = Array.isArray(names)
    ? names.filter((n): n is string => typeof n === "string")
    : [];
  const { fresh: items, already } = splitDuplicates(spoken, onList);
  const skipped = already.map((q) => q.name);
  if (!items.length) return text(200, spokenReply([], skipped));

  const batchId = randomId().slice(0, 8);
  const ops: Op[] = [];
  const added: string[] = [];
  for (const item of items) {
    const id = randomId();
    const name = item.name.slice(0, 120);
    added.push(name);
    ops.push(
      {
        op: "set",
        path: `${hh}/items/${id}`,
        data: {
          name,
          normalizedName: normalizeName(name),
          list: "grocery",
          qty: Math.min(999, Math.max(1, item.qty)),
          unit: "",
          note: "",
          stores: ["target"],
          storeInfo: {},
          status: "open",
          createdBy: uid,
          updatedBy: uid,
          via: "voice",
          voiceKey: key,
          createdAt: { __op: "now" },
          updatedAt: { __op: "now" },
        },
      },
      {
        op: "set",
        path: `${hh}/activity/${randomId()}`,
        data: {
          actorId: uid,
          type: "add",
          itemIds: [id],
          itemNames: [name],
          batchId,
          store: "target",
          detail: "voice",
          voiceKey: key,
          at: { __op: "now" },
        },
      },
    );
  }
  // Note them on the list snapshot, so saying it again before any app opens is caught.
  ops.push({
    op: "set",
    path: openPath,
    merge: true,
    data: {
      names: { __op: "union", values: added.map(normalizeName) },
      at: { __op: "now" },
    },
  });
  const res = await hub("/write", uid, {
    method: "POST",
    body: JSON.stringify({ ops }),
  });
  if (!res.ok)
    return text(502, "Couldn’t reach your list. Try again in a minute.");
  return text(200, spokenReply(added, skipped));
}
