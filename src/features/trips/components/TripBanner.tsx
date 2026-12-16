import { Avatar } from "../../../shared/components/ui";
import { storeDef } from "../../../shared/models/stores";
import type { Household, Trip } from "../../../shared/models/types";

/** One banner per trip in progress: who's shopping where, and End trip or Join. */
export function TripBanners({
  trips,
  household,
  uid,
  onEnd,
  onJoin,
}: {
  trips: Trip[];
  household: Household;
  uid: string;
  onEnd: (trip: Trip) => void;
  onJoin: (trip: Trip) => void;
}) {
  if (!trips.length) return null;
  return (
    <div className="trip-banners">
      {trips.map((trip) => {
        const mine = trip.participants.includes(uid);
        const starter = household.members[trip.startedBy];
        const store = storeDef(trip.store).name;
        const title = mine
          ? trip.mode === "together"
            ? "Shopping together"
            : "You’re shopping solo"
          : `${starter?.name ?? "Someone"} is shopping${trip.mode === "solo" ? " solo" : ""}`;
        return (
          <div className="trip-banner" key={trip.id}>
            <span className="trip-live" aria-hidden="true" />
            <div className="trip-text">
              <b>{title}</b>
              <span>at {store}</span>
            </div>
            <Avatar member={starter} size={22} />
            {mine ? (
              <button className="btn small" onClick={() => onEnd(trip)}>
                End trip
              </button>
            ) : (
              <button className="btn small" onClick={() => onJoin(trip)}>
                Join
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
