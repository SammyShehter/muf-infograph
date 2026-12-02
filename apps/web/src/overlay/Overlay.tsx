import type { ResolvedSeat } from "@muf/shared";
import { useRoom } from "../api";
import "./overlay.scss";

function Card({ seat, number }: { seat: ResolvedSeat; number: number }) {
  const role = seat.role === "civilian" ? "citizen" : seat.role;
  const status = `${seat.dead ? "dead" : "alive"} ${seat.voted ? "vote" : "noVote"}`;
  return (
    <div className="player-wrapper">
      {seat.dead && <div className="not-alive dead-icon" />}
      {seat.voted && <div className="not-alive voted-icon" />}
      <div
        className={`player-card side-front ${role} ${seat.revealed ? "side--front" : ""} ${status}`}
      >
        <img
          src={
            seat.player?.imageUrl ??
            (seat.role === "sheriff" ? "/Herald-sheriff.jpg" : "/Herald.jpg")
          }
          alt=""
          loading="eager"
          decoding="async"
          width={210}
          height={190}
        />
        {(seat.dead || seat.voted) && <div className="background-dead-voted" />}
      </div>
      <div
        className={`player-card side-back ${role}-card ${seat.revealed ? "side--back" : ""} ${status}`}
      />
      {seat.player && (
        <div className="player-bottom">
          <span className={`player-number ${role}`}>{number}</span>
          <span className="player-name">{seat.player.name}</span>
        </div>
      )}
    </div>
  );
}
export function Overlay({ id }: { id: number }) {
  const { room } = useRoom(id);
  return (
    room && (
      <div className="backgroundBlur">
        <div className="App">
          {room.seats.map((seat, i) => (
            <Card key={i} seat={seat} number={i + 1} />
          ))}
        </div>
      </div>
    )
  );
}
