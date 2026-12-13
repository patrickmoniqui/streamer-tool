import { useState, type CSSProperties } from 'react';
import { t } from '../lib/i18n';
import type { GoalAnimationStyle, GoalEvent, TeamRecord } from '../lib/types';

export interface GoalFlashState {
  key: number;
  team: TeamRecord;
  alignment: 'away' | 'home';
  gameId?: number;
  /** Score right after the goal; used to find the matching scorer in the feed. */
  awayScore?: number;
  homeScore?: number;
  /** Settings/debug flash: show a recent or sample scorer. */
  preview?: boolean;
  /** Headline instead of "GOAL!", e.g. "TOUCHDOWN!" in football. */
  label?: string;
  scorer?: GoalEvent;
}

/** The scorer card waits for the team burst to finish before sliding in. */
const SCORER_CARD_DELAY_MS = 10_000;

const STRENGTH_LABELS: Record<string, string> = {
  pp: t.ppg,
  sh: t.shg,
};

function getOrdinalPeriod(scorer: GoalEvent): string | null {
  const descriptor = scorer.periodDescriptor;
  const number = descriptor?.number ?? scorer.period;

  if (descriptor?.periodType === 'OT') {
    return t.ot(number && number > 4 ? number - 3 : 1);
  }

  if (descriptor?.periodType === 'SO') {
    return t.so;
  }

  if (!number) {
    return null;
  }

  return t.ordinal(number);
}

function getScorerTags(scorer: GoalEvent): string[] {
  const tags: string[] = [];
  const strength = scorer.strength ? STRENGTH_LABELS[scorer.strength] : undefined;

  if (strength) {
    tags.push(strength);
  }

  if (scorer.goalModifier === 'empty-net') {
    tags.push(t.eng);
  }

  if (scorer.goalModifier === 'penalty-shot') {
    tags.push(t.penaltyShotTag);
  }

  return tags;
}

function getInitials(scorer: GoalEvent): string {
  const first = scorer.firstName?.default?.[0] ?? '';
  const last = scorer.lastName?.default?.[0] ?? scorer.name.default.split(' ').pop()?.[0] ?? '';

  return `${first}${last}`.toUpperCase() || '?';
}

function GoalScorerCard({ goalFlash, scorer }: { goalFlash: GoalFlashState; scorer: GoalEvent }) {
  // If the scorer shows up late in the feed, slide in right away instead of
  // waiting another full burst.
  // Computed once per mount so later polls don't shift a running animation.
  // The card has its own timeline (in at 10s, out at --goal-scorer-end), so it
  // can stay up after the team burst fades. Both delays are measured from the
  // goal, not from when the scorer showed up in the feed.
  const [elapsedMs] = useState(() => Math.max(0, Date.now() - goalFlash.key));
  const delayMs = Math.max(0, SCORER_CARD_DELAY_MS - elapsedMs);
  const fullName =
    scorer.firstName?.default && scorer.lastName?.default
      ? `${scorer.firstName.default} ${scorer.lastName.default}`
      : scorer.name.default;
  const assists = scorer.assists ?? [];
  const period = getOrdinalPeriod(scorer);
  const tags = getScorerTags(scorer);

  return (
    <div
      className={`goal-flash-scorer goal-flash-scorer-${goalFlash.alignment}`}
      style={
        {
          '--goal-scorer-delay': `${delayMs}ms`,
          '--goal-scorer-elapsed': `${elapsedMs}ms`,
        } as CSSProperties
      }
    >
      <div className="goal-flash-scorer-photo">
        {scorer.mugshot ? (
          <img src={scorer.mugshot} alt="" />
        ) : (
          <span className="goal-flash-scorer-initials">{getInitials(scorer)}</span>
        )}
      </div>
      <div className="goal-flash-scorer-body">
        <div className="goal-flash-scorer-name-row">
          <span className="goal-flash-scorer-name">{fullName}</span>
          {scorer.goalsToDate ? (
            <span className="goal-flash-scorer-count">({scorer.goalsToDate})</span>
          ) : null}
          {tags.map((tag) => (
            <span key={tag} className="goal-flash-scorer-tag">
              {tag}
            </span>
          ))}
        </div>
        <div className="goal-flash-scorer-assists">
          {assists.length ? (
            <>
              <span className="goal-flash-scorer-label">{t.assists}</span>
              {assists
                .map((assist) =>
                  assist.assistsToDate
                    ? `${assist.name.default} (${assist.assistsToDate})`
                    : assist.name.default,
                )
                .join(', ')}
            </>
          ) : (
            <span className="goal-flash-scorer-label">{t.unassisted}</span>
          )}
          {period || scorer.timeInPeriod ? (
            <span className="goal-flash-scorer-time">
              {[period, scorer.timeInPeriod].filter(Boolean).join(' ')}
            </span>
          ) : null}
        </div>
      </div>
      <LogoMark goalFlash={goalFlash} className="goal-flash-scorer-logo" />
    </div>
  );
}

function getTeamLogo(team: TeamRecord): string | undefined {
  return team.logo ?? team.darkLogo;
}

const LOGO_PARTICLE_COUNT = 18;

function LogoMark({
  goalFlash,
  className,
}: {
  goalFlash: GoalFlashState;
  className: string;
}) {
  const logo = getTeamLogo(goalFlash.team);

  return logo ? (
    <img
      src={logo}
      alt={`${goalFlash.team.abbrev} logo`}
      className={className}
    />
  ) : (
    <span className={`${className} goal-flash-logo-fallback`}>
      {goalFlash.team.abbrev}
    </span>
  );
}

export function GoalFlash({
  goalFlash,
  animationStyle = 'logo-storm',
}: {
  goalFlash: GoalFlashState;
  animationStyle?: GoalAnimationStyle;
}) {
  return (
    <>
      <div
        className={`goal-flash goal-flash-${goalFlash.alignment} goal-flash-${animationStyle}`}
        data-goal-animation={animationStyle}
      >
        <div className="goal-flash-logo-field" aria-hidden="true">
          {Array.from({ length: LOGO_PARTICLE_COUNT }, (_, index) => (
            <LogoMark
              key={index}
              goalFlash={goalFlash}
              className="goal-flash-particle-logo"
            />
          ))}
        </div>
        <div className="goal-flash-content">
          <div className="goal-flash-kicker">{goalFlash.label ?? t.goal}</div>
          <div className="goal-flash-team">
            <LogoMark goalFlash={goalFlash} className="goal-flash-logo" />
            <span className="goal-flash-abbrev">{goalFlash.team.abbrev}</span>
          </div>
        </div>
      </div>
      {/* Sibling, not child: the card must outlive the burst's fade-out. */}
      {goalFlash.scorer ? (
        <GoalScorerCard
          key={goalFlash.scorer.playerId}
          goalFlash={goalFlash}
          scorer={goalFlash.scorer}
        />
      ) : null}
    </>
  );
}
