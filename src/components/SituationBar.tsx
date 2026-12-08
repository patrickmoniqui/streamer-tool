import { useEffect, useRef, useState } from 'react';
import { t } from '../lib/i18n';
import { formatSeconds, getPowerPlayLength, type SituationInfo } from '../lib/gameExtras';

/**
 * Counts the power-play clock down between polls, like the game clock on TV.
 * The feed updates every ~20s; in between it ticks locally while play runs.
 */
function useSituationClock(
  info: SituationInfo,
  clockRunning: boolean,
): { seconds: number; progress: number } | null {
  const reported = info.secondsRemaining;
  const situationKey = `${info.kind}-${info.alignment}`;
  const [base, setBase] = useState(() => ({ seconds: reported, at: Date.now() }));
  const [now, setNow] = useState(() => Date.now());
  // Longest time left seen in this situation sets the bar length (2, 4 or 5 min).
  const peakRef = useRef<{ key: string; seconds: number }>({ key: situationKey, seconds: reported ?? 0 });

  if (peakRef.current.key !== situationKey) {
    peakRef.current = { key: situationKey, seconds: reported ?? 0 };
  } else if (reported !== null && reported > peakRef.current.seconds) {
    peakRef.current.seconds = reported;
  }

  useEffect(() => {
    setBase({ seconds: reported, at: Date.now() });
    setNow(Date.now());
  }, [reported]);

  useEffect(() => {
    if (reported === null || !clockRunning) return;
    const intervalId = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(intervalId);
  }, [reported, clockRunning]);

  if (base.seconds === null || reported === null) return null;
  const elapsed = clockRunning ? Math.floor((now - base.at) / 1_000) : 0;
  const seconds = Math.max(0, base.seconds - elapsed);
  const length = getPowerPlayLength(peakRef.current.seconds);
  return { seconds, progress: Math.min(1, seconds / length) };
}

function Track({ progress, className }: { progress: number; className: string }) {
  return (
    <span className={className} aria-hidden="true">
      <span className="situation-fill" style={{ transform: `scaleX(${progress})` }} />
    </span>
  );
}

/**
 * Stacked layout: sits in the team's own row, in place of the team name,
 * with a draining line along the row's bottom edge. The row keeps its size.
 */
export function RowSituation({ info, clockRunning }: { info: SituationInfo; clockRunning: boolean }) {
  const clock = useSituationClock(info, clockRunning);

  return (
    <>
      <span className={`team-situation team-situation-${info.kind}`} role="status">
        <span className="status-pill status-pill-live team-situation-pill">
          {info.kind === 'power-play' ? t.powerPlay : t.emptyNet}
        </span>
        {clock ? <span className="team-situation-clock">{formatSeconds(clock.seconds)}</span> : null}
      </span>
      {clock ? <Track progress={clock.progress} className="situation-track" /> : null}
    </>
  );
}

/** Compact layout: a square red banner under the game clock, in the middle section. */
export function CompactSituation({ info, clockRunning }: { info: SituationInfo; clockRunning: boolean }) {
  const clock = useSituationClock(info, clockRunning);

  return (
    <div className={`compact-situation compact-situation-${info.kind}`} role="status">
      {info.team.abbrev} {info.kind === 'power-play' ? t.powerPlayShort : t.emptyNetShort}
      {clock ? <span className="compact-situation-clock">{formatSeconds(clock.seconds)}</span> : null}
    </div>
  );
}

/** Compact layout: the draining line along the bottom of that team's half. */
export function CompactSituationTrack({ info, clockRunning }: { info: SituationInfo; clockRunning: boolean }) {
  const clock = useSituationClock(info, clockRunning);
  return clock ? <Track progress={clock.progress} className="situation-track" /> : null;
}
