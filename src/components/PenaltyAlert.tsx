import type { PenaltyAlertState } from '../lib/usePenaltyAlert';
import { penaltyName, t } from '../lib/i18n';

const PENALTY_TYPES: Record<string, string> = {
  MIN: t.penaltyMinor,
  MAJ: t.penaltyMajor,
  BEN: t.penaltyBenchMinor,
  MIS: t.penaltyMisconduct,
  GMI: t.penaltyGameMisconduct,
  MAT: t.penaltyMatch,
  PS: t.penaltyShot,
};

function formatDescription(desc: string | null): string {
  const text = penaltyName(desc)?.trim();
  if (!text) return t.penalty;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Same card as the goal scorer, coloured for the penalized team. */
export function PenaltyAlert({ alert }: { alert: PenaltyAlertState }) {
  const { penalty, team } = alert;
  const playerName = penalty.player?.name ?? (penalty.servedBy ? t.servedBy(penalty.servedBy) : team.abbrev);
  const number = penalty.player?.number;
  const minutes = penalty.duration ? t.minutes(penalty.duration) : null;
  const kind = penalty.type ? PENALTY_TYPES[penalty.type] : undefined;
  const logo = team.logo ?? team.darkLogo;

  return (
    <div className={`goal-flash-scorer goal-flash-scorer-${alert.alignment} goal-flash-penalty`} role="status">
      <div className="goal-flash-scorer-photo">
        <span className="goal-flash-scorer-initials">{number !== null && number !== undefined ? `#${number}` : team.abbrev}</span>
      </div>
      <div className="goal-flash-scorer-body">
        <div className="goal-flash-scorer-name-row">
          <span className="goal-flash-scorer-name">{playerName}</span>
          {minutes ? <span className="goal-flash-scorer-tag">{minutes}</span> : null}
        </div>
        <div className="goal-flash-scorer-assists">
          <span className="goal-flash-scorer-label">{kind && penalty.type !== 'MIN' ? kind : t.penalty}</span>
          {formatDescription(penalty.desc)}
        </div>
      </div>
      {logo ? (
        <img src={logo} alt={`${team.abbrev} logo`} className="goal-flash-scorer-logo" />
      ) : (
        <span className="goal-flash-scorer-logo goal-flash-logo-fallback">{team.abbrev}</span>
      )}
    </div>
  );
}
