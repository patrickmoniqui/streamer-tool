import { useEffect, useMemo, useState } from 'react';
import { SelectedScoreboardCard } from '../components/SelectedScoreboardCard';
import {
  getAnalyticsInstallId,
  getInstallIdFromSearch,
  startOverlayHeartbeat,
  trackAnalyticsEvent,
} from '../lib/analytics';
import { fetchPublicGameScoreProfile } from '../lib/gameScoreProfile';
import { mergeConfigOverrides, parseConfig, parseConfigOverrides } from '../lib/urlState';
import { useOverlayData } from '../lib/useOverlayData';
import { useLivePlayReloadBlocker, wasAutoReloaded } from '../lib/autoUpdate';
import { findNextGame, findPreviousFinalGame } from '../lib/gameSelection';

export function OverlayPage() {
  const [config, setConfig] = useState(() => parseConfig(window.location.search));
  const [profileError, setProfileError] = useState<string | null>(null);
  const profileId = useMemo(
    () => new URLSearchParams(window.location.search).get('profile')?.trim() ?? '',
    [],
  );
  const [profileLoading, setProfileLoading] = useState(() => Boolean(profileId));
  const installId = useMemo(
    () => getInstallIdFromSearch(window.location.search) ?? getAnalyticsInstallId(),
    [],
  );
  const { data, error } = useOverlayData(config);
  const previousGame = findPreviousFinalGame(data.selectedGame, data.games);
  const nextGame = findNextGame(data.selectedGame, data.games, config.teams);
  // `?debugGoal=away|home` replays a goal (with scorer card) once a game loads.
  const debugGoalAlignment = useMemo((): 'away' | 'home' | null => {
    const value = new URLSearchParams(window.location.search).get('debugGoal')?.toLowerCase();
    return value === 'away' || value === 'home' ? value : null;
  }, []);
  // `?debugPenalty=away|home` shows a sample penalty card on that team.
  const debugPenaltyAlignment = useMemo((): 'away' | 'home' | null => {
    const value = new URLSearchParams(window.location.search).get('debugPenalty')?.toLowerCase();
    return value === 'away' || value === 'home' ? value : null;
  }, []);
  // Experimental, off unless the URL has `?clips=1`: goal highlight clips in the compact scorebug.
  // `?debugClip=<NHL video id>` plays one clip to try it.
  const replayClips = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const debugVideoId = params.get('debugClip')?.match(/^\d{6,20}$/)?.[0] ?? null;
    const enabled = params.get('clips') === '1';
    return enabled || debugVideoId ? { enabled, debugVideoId } : null;
  }, []);
  const hasGame = Boolean(data.selectedGame ?? data.selectedGames[0]);
  const debugPenalty = useMemo(
    () => (debugPenaltyAlignment && hasGame ? { key: Date.now(), alignment: debugPenaltyAlignment } : null),
    [debugPenaltyAlignment, hasGame],
  );
  // `?debugGameStart=1` plays the "Game starting soon" animation once a game loads.
  const wantsDebugGameStart = useMemo(
    () => new URLSearchParams(window.location.search).get('debugGameStart') === '1',
    [],
  );
  const debugGameStart = useMemo(
    () => (wantsDebugGameStart && hasGame ? { key: Date.now() } : null),
    [wantsDebugGameStart, hasGame],
  );
  const debugGoalFlash = useMemo(
    () => (debugGoalAlignment && hasGame ? { key: Date.now(), alignment: debugGoalAlignment } : null),
    [debugGoalAlignment, hasGame],
  );

  useLivePlayReloadBlocker(
    'scoreboard',
    data.selectedGames.length ? data.selectedGames : data.selectedGame ? [data.selectedGame] : [],
  );

  useEffect(() => {
    // An auto-update reload is the same overlay still running, not a new load.
    if (wasAutoReloaded) return;
    void trackAnalyticsEvent('overlay_loaded', config, { installId });
  }, [config, installId]);

  useEffect(
    () =>
      startOverlayHeartbeat({
        overlay: window.location.pathname.includes('/game-score/') ? 'game-score' : 'scoreboard',
        installId,
        profileId,
        channel: config.channel,
      }),
    [installId, profileId, config.channel],
  );

  useEffect(() => {
    if (!profileId) {
      return;
    }

    const controller = new AbortController();
    const overrides = parseConfigOverrides(window.location.search);

    void fetchPublicGameScoreProfile(profileId, controller.signal)
      .then((profile) => {
        setConfig(mergeConfigOverrides(profile.config, overrides));
        setProfileError(null);
        setProfileLoading(false);
      })
      .catch((profileFetchError) => {
        if (!controller.signal.aborted) {
          setProfileError(
            profileFetchError instanceof Error
              ? profileFetchError.message
              : 'Unable to load this saved overlay profile.',
          );
          setProfileLoading(false);
        }
      });

    return () => controller.abort();
  }, [profileId]);

  return (
    <main className="overlay-page">
      {profileLoading || profileError || error ? (
        <div className="overlay-error">
          {profileLoading ? 'Loading saved overlay profile…' : profileError ?? error}
        </div>
      ) : (
        <SelectedScoreboardCard
          displayMode={data.displayMode}
          selectedGame={data.selectedGame}
          selectedGames={data.selectedGames}
          previousGame={previousGame}
          nextGame={nextGame}
          showClock={config.showClock}
          muted={config.muted}
          style={config.style}
          layout={config.layout}
          goalAnimation={config.goalAnimation}
          showCredit
          debugGoalFlash={debugGoalFlash}
          debugPenalty={debugPenalty}
          replayClips={replayClips}
          debugGameStart={debugGameStart}
          className="overlay-card"
        />
      )}
    </main>
  );
}
