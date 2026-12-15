import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { getLobbyStatus, LOBBY_STATUSES, type CurrentParticipantTeamState, type LobbyStatus } from '../../utils/team-state';
import styles from './LobbyStatusSelect.module.sass';

export function LobbyStatusSelect({ tournamentId, seasonNumber, team, onChanged, canEdit = true, organizer = false }: {
  tournamentId: string;
  seasonNumber: number;
  organizer?: boolean;
  team: CurrentParticipantTeamState & { id: string; name: string };
  onChanged: () => void | Promise<void>;
  canEdit?: boolean;
}) {
  const text = useTranslations('lobby');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = getLobbyStatus(team);
  async function change(next: LobbyStatus) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/app?route=lobby-status', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tournamentId, seasonNumber, teamId: team.id, status: next }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || text('saveError'));
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : text('saveError'));
    } finally { setBusy(false); }
  }
  return <div className={styles.root}>
    {canEdit ? <span className={styles.selectWrap}>
      <select className={styles.select} aria-label={text('statusForTeam', { team: team.name })} value={status} disabled={busy} onChange={(event) => void change(event.target.value as LobbyStatus)}>
        {LOBBY_STATUSES.filter(value => organizer || value !== 'ready_to_join' || status === value).map(value => <option key={value} value={value}>{text(value)}</option>)}
      </select>
    </span> : <span>{text(status)}</span>}
    {error && <p className={styles.error} role="alert">{error}</p>}
  </div>;
}
