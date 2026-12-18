import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuthenticator } from '@aws-amplify/ui-react';
import { fetchAuthSession, fetchUserAttributes } from 'aws-amplify/auth';
import { generateClient } from 'aws-amplify/data';
import type { Schema } from '../amplify/data/resource';
import './App.css';

const client = generateClient<Schema>();
const CURRENCIES = ['AUD', 'USD', 'INR', 'EUR', 'GBP'];
const EXCHANGE_KEY = 'santa.exchangeId';

type Json = Record<string, unknown>;
type Tab = 'home' | 'start' | 'join' | 'game' | 'players' | 'wishes' | 'person';

type ExchangeRow = {
  id: string;
  name: string;
  budgetAmount: number;
  currency: string;
  exchangeDate?: string | null;
  joinCode?: string | null;
  status?: string | null;
  hostOwner?: string | null;
};

type ParticipantRow = {
  id: string;
  name: string;
  city?: string | null;
  email: string;
  owner: string;
  excludedEmails?: string[] | null;
};

type WishRow = {
  id: string;
  title: string;
  link?: string | null;
  note?: string | null;
  price?: number | null;
};

type WishJson = {
  title?: string;
  link?: string;
  note?: string;
  price?: number;
};

type AssignmentPayload = {
  receiver?: { name?: string; city?: string; email?: string };
  wishlist?: WishJson[];
  revision?: number;
};

function parseJsonResult(data: unknown): Json | null {
  if (data == null) return null;
  if (typeof data === 'string') {
    try {
      return JSON.parse(data) as Json;
    } catch {
      return null;
    }
  }
  return data as Json;
}

function revisionKey(exchangeId: string) {
  return `santa.rev.${exchangeId}`;
}

export default function App() {
  const { signOut, user } = useAuthenticator();
  const [sub, setSub] = useState('');
  const [email, setEmail] = useState('');
  const [exchangeId, setExchangeId] = useState(() => localStorage.getItem(EXCHANGE_KEY) ?? '');
  const [exchange, setExchange] = useState<ExchangeRow | null>(null);
  const [participants, setParticipants] = useState<ParticipantRow[]>([]);
  const [wishes, setWishes] = useState<WishRow[]>([]);
  const [excludedEmails, setExcludedEmails] = useState<string[]>([]);
  const [assignment, setAssignment] = useState<AssignmentPayload | null>(null);
  const [drawn, setDrawn] = useState(false);
  const [hostFlag, setHostFlag] = useState(false);
  const [bannerCode, setBannerCode] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [changedNotice, setChangedNotice] = useState(false);
  const [confirmKind, setConfirmKind] = useState<'draw' | 'leave' | 'remove' | null>(null);
  const [removeTarget, setRemoveTarget] = useState<ParticipantRow | null>(null);
  const [tab, setTab] = useState<Tab>('home');

  const [hostName, setHostName] = useState('');
  const [hostBudget, setHostBudget] = useState('50');
  const [hostCurrency, setHostCurrency] = useState('AUD');
  const [hostDate, setHostDate] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [joinName, setJoinName] = useState('');
  const [joinCity, setJoinCity] = useState('');
  const [wishTitle, setWishTitle] = useState('');
  const [wishLink, setWishLink] = useState('');
  const [wishNote, setWishNote] = useState('');
  const [wishPrice, setWishPrice] = useState('');

  const me = useMemo(() => participants.find((p) => p.owner === sub) ?? null, [participants, sub]);
  const isHost = hostFlag || Boolean(exchange?.hostOwner && exchange.hostOwner === sub);
  const shareCode = bannerCode ?? (isHost ? exchange?.joinCode ?? null : null);
  const inGame = Boolean(exchangeId && exchange);

  useEffect(() => {
    void (async () => {
      const session = await fetchAuthSession();
      setSub(session.userSub ?? session.tokens?.idToken?.payload.sub ?? '');
      const attrs = await fetchUserAttributes();
      setEmail(attrs.email ?? user?.signInDetails?.loginId ?? '');
      setJoinName((n) => n || (attrs.name ?? user?.username ?? ''));
    })();
  }, [user]);

  const refresh = useCallback(async () => {
    if (!sub || !exchangeId) return;
    setBusy(true);
    setMessage(null);
    try {
      const exchangeResult = await client.models.Exchange.get({ id: exchangeId });
      const ex = exchangeResult.data;
      if (!ex) {
        localStorage.removeItem(EXCHANGE_KEY);
        setExchangeId('');
        setExchange(null);
        setParticipants([]);
        setWishes([]);
        setAssignment(null);
        setDrawn(false);
        setBannerCode(null);
        return;
      }
      setExchange({
        id: ex.id,
        name: ex.name ?? '',
        budgetAmount: ex.budgetAmount ?? 0,
        currency: ex.currency ?? 'AUD',
        exchangeDate: ex.exchangeDate,
        joinCode: ex.joinCode,
        status: ex.status,
        hostOwner: ex.hostOwner,
      });
      const peopleResult = await client.models.Participant.listParticipantsByExchange({ exchangeId });
      const people = (peopleResult.data ?? []).filter(Boolean) as ParticipantRow[];
      setParticipants(people);
      const mine = people.find((p) => p.owner === sub);
      if (mine) {
        setExcludedEmails(mine.excludedEmails ?? []);
        const wishResult = await client.models.WishlistItem.listByParticipant({ participantId: mine.id });
        setWishes((wishResult.data ?? []).filter(Boolean) as WishRow[]);
      } else {
        setWishes([]);
      }
      const mineResult = await client.queries.myAssignment({ exchangeId });
      if (mineResult.errors) {
        setMessage({ kind: 'error', text: mineResult.errors.map((e) => e.message).join('; ') });
        return;
      }
      const payload = parseJsonResult(mineResult.data);
      if (payload && payload.ok === true) {
        setDrawn(payload.drawn === true);
        if (typeof payload.isHost === 'boolean') setHostFlag(payload.isHost);
        setAssignment((payload as unknown as AssignmentPayload) ?? null);
        const revision = typeof payload.revision === 'number' ? payload.revision : 0;
        const seen = Number(localStorage.getItem(revisionKey(exchangeId)) ?? '0');
        if (revision > seen) {
          if (seen > 0) setChangedNotice(true);
          localStorage.setItem(revisionKey(exchangeId), String(revision));
        }
      } else if (payload && typeof payload.error === 'string') {
        setAssignment(null);
        setDrawn(false);
        setMessage({ kind: 'error', text: payload.error });
      }
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Could not load the game.' });
    } finally {
      setBusy(false);
    }
  }, [exchangeId, sub]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!exchangeId) setTab('home');
    else if (tab === 'home' || tab === 'start' || tab === 'join') setTab('game');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exchangeId]);

  async function startGame() {
    setMessage(null);
    const budget = Number(hostBudget);
    if (!hostName.trim()) return setMessage({ kind: 'error', text: 'Type a game name.' });
    if (!Number.isFinite(budget) || budget <= 0) {
      return setMessage({ kind: 'error', text: 'Type a money limit above zero.' });
    }
    setBusy(true);
    try {
      const result = await client.mutations.startExchange({
        name: hostName.trim(),
        budgetAmount: Math.round(budget),
        currency: hostCurrency,
        exchangeDate: hostDate || undefined,
      });
      const payload = parseJsonResult(result.data);
      if (result.errors) {
        setMessage({ kind: 'error', text: result.errors.map((e) => e.message).join('; ') });
        return;
      }
      if (!payload || payload.ok !== true) {
        setMessage({ kind: 'error', text: typeof payload?.error === 'string' ? payload.error : 'Could not start the game.' });
        return;
      }
      const ex = payload.exchange as { id?: string; joinCode?: string } | undefined;
      if (ex?.id) {
        localStorage.setItem(EXCHANGE_KEY, ex.id);
        setHostFlag(true);
        if (ex.joinCode) setBannerCode(ex.joinCode);
        setExchangeId(ex.id);
        setTab('game');
        setMessage({ kind: 'success', text: 'Game created. Share the code below with your friends.' });
      }
    } finally {
      setBusy(false);
    }
  }

  async function joinGame() {
    setMessage(null);
    const code = joinCode.trim().toUpperCase();
    if (code.length !== 6) return setMessage({ kind: 'error', text: 'The code has six letters or numbers.' });
    if (!joinName.trim()) return setMessage({ kind: 'error', text: 'Type your name.' });
    setBusy(true);
    try {
      const result = await client.mutations.joinExchange({
        joinCode: code,
        name: joinName.trim(),
        city: joinCity.trim(),
        email,
      });
      const payload = parseJsonResult(result.data);
      if (result.errors) {
        setMessage({ kind: 'error', text: result.errors.map((e) => e.message).join('; ') });
        return;
      }
      if (!payload || payload.ok !== true) {
        setMessage({ kind: 'error', text: typeof payload?.error === 'string' ? payload.error : 'Could not join.' });
        return;
      }
      const id = typeof payload.exchangeId === 'string' ? payload.exchangeId : '';
      if (id) {
        localStorage.setItem(EXCHANGE_KEY, id);
        setExchangeId(id);
      } else {
        await refresh();
      }
      setTab('game');
      setMessage({ kind: 'success', text: 'You joined the game.' });
    } finally {
      setBusy(false);
    }
  }

  async function saveBans(next: string[]) {
    const result = await client.mutations.setExclusions({ exchangeId, excludedEmails: next });
    const payload = parseJsonResult(result.data);
    if (!payload || payload.ok !== true) {
      setMessage({ kind: 'error', text: typeof payload?.error === 'string' ? payload.error : 'Could not save your ticked names.' });
      return;
    }
    setExcludedEmails(next);
  }

  function toggleBan(participantEmail: string) {
    const next = excludedEmails.includes(participantEmail)
      ? excludedEmails.filter((e) => e !== participantEmail)
      : [...excludedEmails, participantEmail];
    void saveBans(next);
  }

  async function drawNow() {
    setConfirmKind(null);
    setBusy(true);
    try {
      const result = await client.mutations.drawAssignments({ exchangeId });
      const payload = parseJsonResult(result.data);
      if (!payload || payload.ok !== true) {
        setMessage({ kind: 'error', text: typeof payload?.error === 'string' ? payload.error : 'Could not pick names.' });
        return;
      }
      setMessage({ kind: 'success', text: 'Names are picked. Open the "My person" tab.' });
      await refresh();
      setTab('person');
    } finally {
      setBusy(false);
    }
  }

  async function leaveNow() {
    setConfirmKind(null);
    setBusy(true);
    try {
      const result = await client.mutations.leaveExchange({ exchangeId });
      const payload = parseJsonResult(result.data);
      if (!payload || payload.ok !== true) {
        setMessage({ kind: 'error', text: typeof payload?.error === 'string' ? payload.error : 'Could not leave the game.' });
        await refresh();
        return;
      }
      localStorage.removeItem(EXCHANGE_KEY);
      localStorage.removeItem(revisionKey(exchangeId));
      setExchangeId('');
      setExchange(null);
      setParticipants([]);
      setWishes([]);
      setAssignment(null);
      setDrawn(false);
      setHostFlag(false);
      setBannerCode(null);
      setChangedNotice(false);
      setTab('home');
      setMessage({ kind: 'success', text: 'You left the game.' });
    } finally {
      setBusy(false);
    }
  }

  async function removePlayerNow() {
    const target = removeTarget;
    setConfirmKind(null);
    setRemoveTarget(null);
    if (!target) return;
    setBusy(true);
    try {
      const result = await client.mutations.removePlayer({ exchangeId, participantId: target.id });
      const payload = parseJsonResult(result.data);
      if (!payload || payload.ok !== true) {
        setMessage({ kind: 'error', text: typeof payload?.error === 'string' ? payload.error : 'Could not remove that player.' });
        return;
      }
      setMessage({ kind: 'success', text: `${target.name} was removed.` });
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function addWish() {
    setMessage(null);
    if (!wishTitle.trim()) return setMessage({ kind: 'error', text: 'Type what you wish for.' });
    if (!me) return;
    const price = wishPrice.trim() === '' ? undefined : Number(wishPrice);
    if (price !== undefined && (!Number.isFinite(price) || price < 0)) {
      return setMessage({ kind: 'error', text: 'Price must be a number, or empty.' });
    }
    setBusy(true);
    try {
      const result = await client.models.WishlistItem.create({
        exchangeId,
        participantId: me.id,
        title: wishTitle.trim(),
        link: wishLink.trim() || undefined,
        note: wishNote.trim() || undefined,
        price,
        owner: sub,
      });
      if (result.errors) {
        setMessage({ kind: 'error', text: result.errors.map((e) => e.message).join('; ') });
        return;
      }
      setWishTitle('');
      setWishLink('');
      setWishNote('');
      setWishPrice('');
      await refresh();
      setMessage({ kind: 'success', text: 'Wish added.' });
    } finally {
      setBusy(false);
    }
  }

  async function removeWish(id: string) {
    await client.models.WishlistItem.delete({ id });
    await refresh();
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setMessage({ kind: 'success', text: 'Code copied.' });
    } catch {
      setMessage({ kind: 'error', text: 'Copy failed. Select the code by hand.' });
    }
  }

  function confirmAction() {
    if (confirmKind === 'draw') void drawNow();
    if (confirmKind === 'leave') void leaveNow();
    if (confirmKind === 'remove') void removePlayerNow();
  }

  const tabs: { id: Tab; label: string }[] = inGame
    ? [
        { id: 'game', label: 'Game' },
        { id: 'players', label: 'Players' },
        { id: 'wishes', label: 'My wishes' },
        { id: 'person', label: 'My person' },
      ]
    : [
        { id: 'home', label: 'How it works' },
        { id: 'start', label: 'Start a game' },
        { id: 'join', label: 'Join a game' },
      ];

  const tooFewPlayers = participants.length < 3;

  return (
    <div className="site">
      <header className="site-header">
        <div className="site-header-inner">
          <span className="brand">🎁 Secret Santa, Sorted</span>
          <nav className="tabs" aria-label="Main">
            {tabs.map((t) => (
              <button
                key={t.id}
                className={`tab ${tab === t.id ? 'active' : ''}`}
                onClick={() => setTab(t.id)}
                aria-current={tab === t.id ? 'page' : undefined}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <button className="ghost" onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>

      <main className="santa">
        <p className="santa-message" role="status" aria-live="polite">
          {message ? (message.kind === 'error' ? `⚠ ${message.text}` : `✓ ${message.text}`) : ''}
        </p>

        {tab === 'home' && (
          <section className="hero">
            <h2>One Christmas game. Friends in many cities. Zero spoilers.</h2>
            <ol className="steps">
              <li>The host starts a game and gets a six-letter code.</li>
              <li>Friends join with that code and add their city.</li>
              <li>Everyone writes wishes and ticks people they must not draw.</li>
              <li>The host presses one button and the server picks names.</li>
              <li>Each person sees only the one name they give to.</li>
              <li>Someone dropped out? The server quietly fixes the picks.</li>
            </ol>
            <div className="row">
              <button className="primary" onClick={() => setTab('start')}>
                Start a game
              </button>
              <button className="ghost" onClick={() => setTab('join')}>
                Join a game
              </button>
            </div>
          </section>
        )}

        {tab === 'start' && (
          <section className="cards">
            <div className="card">
              <h2>Start a new game</h2>
              <p>You will be the host. You get a code to share.</p>
              <label>
                Game name
                <input value={hostName} onChange={(e) => setHostName(e.target.value)} placeholder="Our friends group" />
              </label>
              <label>
                Money limit per gift
                <input value={hostBudget} onChange={(e) => setHostBudget(e.target.value)} inputMode="numeric" />
              </label>
              <label>
                Money type
                <select value={hostCurrency} onChange={(e) => setHostCurrency(e.target.value)}>
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Gift day (optional)
                <input type="date" value={hostDate} onChange={(e) => setHostDate(e.target.value)} />
              </label>
              <button className="primary" onClick={() => void startGame()} disabled={busy}>
                Create the game
              </button>
            </div>
          </section>
        )}

        {tab === 'join' && (
          <section className="cards">
            <div className="card">
              <h2>Join a game</h2>
              <p>Ask the host for the code.</p>
              <label>
                Code
                <input
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase().trim())}
                  placeholder="A1B2C3"
                  maxLength={6}
                />
              </label>
              <label>
                Your name
                <input value={joinName} onChange={(e) => setJoinName(e.target.value)} />
              </label>
              <label>
                Your city
                <input value={joinCity} onChange={(e) => setJoinCity(e.target.value)} placeholder="Sydney" />
              </label>
              <button className="primary" onClick={() => void joinGame()} disabled={busy}>
                Join
              </button>
            </div>
          </section>
        )}

        {tab === 'game' && exchange && (
          <section className="cards">
            <div className="card">
              <h2>{exchange.name}</h2>
              <p>
                Spend up to: {exchange.currency} {exchange.budgetAmount}
              </p>
              {exchange.exchangeDate ? <p>Gift day: {exchange.exchangeDate}</p> : null}
              <p>{drawn ? 'Names are picked.' : 'Names are not picked yet.'}</p>
              {isHost && !drawn && (
                <>
                  <button className="primary" disabled={busy || tooFewPlayers} onClick={() => setConfirmKind('draw')}>
                    Pick names now
                  </button>
                  {tooFewPlayers && <p className="hint">You need at least three players to pick names.</p>}
                </>
              )}
              <button className="ghost" onClick={() => void refresh()} disabled={busy}>
                {busy ? 'Loading…' : 'Refresh'}
              </button>
              {me && (
                <button className="danger" onClick={() => setConfirmKind('leave')} disabled={busy}>
                  Leave this game
                </button>
              )}
            </div>

            {isHost && shareCode && (
              <div className="card highlight">
                <h2>Your game code</h2>
                <p>Send this code to your friends. They use it on the Join tab.</p>
                <p className="code">{shareCode}</p>
                <button className="primary" onClick={() => void copyCode(shareCode)}>
                  Copy code
                </button>
              </div>
            )}

            {me && drawn && assignment?.receiver && (
              <div className="card highlight">
                <h2>Your person is ready</h2>
                <p>
                  You give a gift to <strong>{assignment.receiver.name}</strong>.
                </p>
                <button className="ghost" onClick={() => setTab('person')}>
                  Open the My person tab
                </button>
              </div>
            )}
          </section>
        )}

        {tab === 'players' && exchange && (
          <section className="cards">
            <div className="card">
              <h2>Players</h2>
              {participants.length === 0 ? (
                <p className="hint">No players yet. Share the code.</p>
              ) : (
                <ul className="people">
                  {participants.map((p) => (
                    <li key={p.id}>
                      <span>
                        <strong>{p.name}</strong> {p.city ? `— ${p.city}` : ''}
                      </span>
                      {isHost && !drawn && p.owner !== sub && (
                        <button
                          className="linkish"
                          onClick={() => {
                            setRemoveTarget(p);
                            setConfirmKind('remove');
                          }}
                        >
                          remove
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {me && !drawn && (
              <div className="card">
                <h2>Do not pick me for</h2>
                <p className="hint">Your tick means you will not give to that person.</p>
                <ul className="exclusions">
                  {participants
                    .filter((p) => p.id !== me.id)
                    .map((p) => (
                      <li key={p.id}>
                        <label>
                          <input
                            type="checkbox"
                            checked={excludedEmails.includes(p.email)}
                            onChange={() => toggleBan(p.email)}
                          />
                          {p.name}
                        </label>
                      </li>
                    ))}
                </ul>
              </div>
            )}
          </section>
        )}

        {tab === 'wishes' && me && (
          <section className="cards">
            <div className="card">
              <h2>My gift wishes</h2>
              <p>Only the person who gets you sees this list.</p>
              {wishes.length === 0 ? (
                <p className="hint">No wishes yet. Add your first one below.</p>
              ) : (
                <ul className="wishlist">
                  {wishes.map((w) => (
                    <li key={w.id}>
                      <div>
                        <strong>{w.title}</strong>
                        {w.price ? <span> — about {w.price}</span> : null}
                        {w.note ? <p className="hint">{w.note}</p> : null}
                        {w.link ? (
                          <p>
                            <a href={w.link} target="_blank" rel="noreferrer">
                              Open link
                            </a>
                          </p>
                        ) : null}
                      </div>
                      <button className="linkish" onClick={() => void removeWish(w.id)}>
                        remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <label>
                What do you wish for?
                <input value={wishTitle} onChange={(e) => setWishTitle(e.target.value)} placeholder="Warm socks" />
              </label>
              <label>
                Link to it (optional)
                <input value={wishLink} onChange={(e) => setWishLink(e.target.value)} placeholder="https://…" />
              </label>
              <label>
                Note (optional)
                <input value={wishNote} onChange={(e) => setWishNote(e.target.value)} placeholder="Size M" />
              </label>
              <label>
                Rough price (optional)
                <input value={wishPrice} onChange={(e) => setWishPrice(e.target.value)} inputMode="decimal" placeholder="25" />
              </label>
              <button className="primary" onClick={() => void addWish()} disabled={busy}>
                Add wish
              </button>
            </div>
          </section>
        )}

        {tab === 'person' && (
          <section className="cards">
            {me && drawn && assignment?.receiver ? (
              <div className="card highlight">
                {changedNotice && <p className="notice">Your assignment changed. Here is your new person.</p>}
                <h2>You give a gift to</h2>
                <p className="receiver">
                  {assignment.receiver.name}
                  {assignment.receiver.city ? ` — ${assignment.receiver.city}` : ''}
                </p>
                <p>Write to them at: {assignment.receiver.email}</p>
                <h3>What they want</h3>
                {(assignment.wishlist ?? []).length === 0 ? (
                  <p className="hint">They have not written wishes yet.</p>
                ) : (
                  <ul className="wishlist">
                    {(assignment.wishlist ?? []).map((w, i) => (
                      <li key={i}>
                        <div>
                          <strong>{w.title}</strong>
                          {w.price ? <span> — about {w.price}</span> : null}
                          {w.note ? <p className="hint">{w.note}</p> : null}
                          {w.link ? (
                            <p>
                              <a href={w.link} target="_blank" rel="noreferrer">
                                Open link
                              </a>
                            </p>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <div className="card">
                <h2>Your person</h2>
                <p className="hint">Names are not picked yet, or you have not joined this game.</p>
              </div>
            )}
          </section>
        )}
      </main>

      <footer className="site-footer">
        <span>The host cannot see assignments.</span>
      </footer>

      {confirmKind && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Please confirm">
          <div className="modal">
            <p>
              {confirmKind === 'draw' && 'Pick names now? Everyone will see only their own person.'}
              {confirmKind === 'leave' && 'Leave this game? Your wishes and ticks go away too.'}
              {confirmKind === 'remove' && `Remove ${removeTarget?.name ?? 'this player'} from the game?`}
            </p>
            <div className="row">
              <button className="primary" onClick={() => confirmAction()} disabled={busy}>
                Yes, go ahead
              </button>
              <button className="ghost" onClick={() => setConfirmKind(null)} disabled={busy}>
                No, go back
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
