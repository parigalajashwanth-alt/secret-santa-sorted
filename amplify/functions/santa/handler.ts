import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import type { Schema } from '../../data/resource';
import { drawSecretSanta, type DrawPerson } from './draw';
import { computeRepair } from './repair';

// The typed `$amplify/env/santa` module only exists after a successful sandbox
// codegen pass, so read the same injected variables from process.env.
const env = process.env as unknown as Parameters<typeof getAmplifyDataClientConfig>[0];

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const CURRENCIES = ['AUD', 'USD', 'INR', 'EUR', 'GBP'];

type LambdaEvent = {
  fieldName?: string;
  arguments?: Record<string, unknown>;
  identity?: { sub?: string; username?: string; claims?: Record<string, string> };
};

type Participant = Schema['Participant']['type'];
type Assignment = Schema['Assignment']['type'];
type WishlistItemRow = Schema['WishlistItem']['type'];

function asList<T>(data: Array<T | null | undefined>): T[] {
  return data.filter((item): item is T => item != null);
}

function subOf(event: LambdaEvent): string {
  return event.identity?.sub ?? event.identity?.username ?? '';
}

function emailOf(event: LambdaEvent, fallback: unknown): string {
  const claimed = event.identity?.claims?.['email'];
  if (typeof claimed === 'string' && claimed.length > 0) return claimed;
  return typeof fallback === 'string' ? fallback : '';
}

function arg(event: LambdaEvent, name: string): string {
  const value = event.arguments?.[name];
  return typeof value === 'string' ? value : '';
}

function argNumber(event: LambdaEvent, name: string): number {
  const value = event.arguments?.[name];
  return typeof value === 'number' ? value : 0;
}

function argStringArray(event: LambdaEvent, name: string): string[] {
  const value = event.arguments?.[name];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function newJoinCode(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return code;
}

function validDate(value: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

async function listParticipants(exchangeId: string): Promise<Participant[]> {
  const { data, errors } = await client.models.Participant.listParticipantsByExchange({ exchangeId });
  if (errors) throw new Error(errors.map((e) => e.message).join('; '));
  return asList<Participant>(data);
}

async function listAssignments(exchangeId: string): Promise<Assignment[]> {
  const { data, errors } = await client.models.Assignment.listAssignmentsByExchange({ exchangeId });
  if (errors) throw new Error(errors.map((e) => e.message).join('; '));
  return asList<Assignment>(data);
}

async function listWishlist(participantId: string): Promise<WishlistItemRow[]> {
  const { data, errors } = await client.models.WishlistItem.listByParticipant({ participantId });
  if (errors) throw new Error(errors.map((e) => e.message).join('; '));
  return asList<WishlistItemRow>(data);
}

async function deleteWishlistOf(participantId: string): Promise<void> {
  for (const item of await listWishlist(participantId)) {
    await client.models.WishlistItem.delete({ id: item.id });
  }
}

async function getExchange(exchangeId: string) {
  const { data, errors } = await client.models.Exchange.get({ id: exchangeId });
  if (errors) throw new Error(errors.map((e) => e.message).join('; '));
  return data ?? null;
}

function emailsOf(p: Participant): string[] {
  return (p.excludedEmails ?? []).filter((e): e is string => typeof e === 'string');
}

function toDrawPeople(participants: Participant[]): DrawPerson[] {
  return participants.map((p) => ({
    participantId: p.id,
    email: p.email,
    excludedEmails: emailsOf(p),
  }));
}

type AssignmentInput = {
  exchangeId: string;
  giverParticipantId: string;
  receiverParticipantId: string;
  receiverName: string;
  receiverCity: string;
  receiverEmail: string;
  giverOwners: string[];
  revision: number;
};

function assignmentFieldsFor(
  exchangeId: string,
  giver: Participant,
  receiver: Participant,
  revision: number,
): AssignmentInput {
  return {
    exchangeId,
    giverParticipantId: giver.id,
    receiverParticipantId: receiver.id,
    receiverName: receiver.name,
    receiverCity: receiver.city ?? '',
    receiverEmail: receiver.email,
    giverOwners: [giver.owner],
    revision,
  };
}

function wishlistJson(rows: WishlistItemRow[]) {
  return rows.map((row) => ({
    title: row.title,
    link: row.link,
    note: row.note,
    price: row.price,
  }));
}

export const handler = async (event: LambdaEvent) => {
  try {
    const sub = subOf(event);
    if (!sub) return { ok: false, error: 'You must be signed in.' };

    switch (event.fieldName) {
      case 'startExchange': {
        const name = arg(event, 'name').trim();
        const budgetAmount = Math.round(argNumber(event, 'budgetAmount'));
        const currency = arg(event, 'currency').trim().toUpperCase();
        const exchangeDate = validDate(arg(event, 'exchangeDate').trim());
        if (!name) return { ok: false, error: 'Type a game name.' };
        if (budgetAmount <= 0) return { ok: false, error: 'Type a money limit above zero.' };
        if (!CURRENCIES.includes(currency)) {
          return { ok: false, error: `Pick one of these money types: ${CURRENCIES.join(', ')}.` };
        }
        const created = await client.models.Exchange.create({
          name,
          budgetAmount,
          currency,
          exchangeDate: exchangeDate ?? '',
          joinCode: newJoinCode(),
          status: 'open',
          owner: sub,
          hostOwner: sub,
        });
        if (created.errors) return { ok: false, error: created.errors.map((e) => e.message).join('; ') };
        return {
          ok: true,
          isHost: true,
          exchange: {
            id: created.data?.id,
            name,
            budgetAmount,
            currency,
            exchangeDate,
            joinCode: created.data?.joinCode,
            status: 'open',
          },
        };
      }

      case 'joinExchange': {
        const joinCode = arg(event, 'joinCode').trim().toUpperCase();
        const name = arg(event, 'name').trim();
        const city = arg(event, 'city').trim();
        const email = emailOf(event, event.arguments?.email).trim().toLowerCase();
        if (joinCode.length !== 6) return { ok: false, error: 'The code has six letters or numbers.' };
        if (!name) return { ok: false, error: 'Type your name.' };
        if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
          return { ok: false, error: 'Your account email looks wrong. Sign in again.' };
        }
        const exchanges = await client.models.Exchange.list({ filter: { joinCode: { eq: joinCode } } });
        if (exchanges.errors) return { ok: false, error: exchanges.errors.map((e) => e.message).join('; ') };
        const exchange = exchanges.data?.filter(Boolean)[0];
        if (!exchange) return { ok: false, error: 'No game has that code.' };
        if (exchange.status !== 'open') {
          return { ok: false, error: 'Names are picked already. No one new can join.' };
        }
        const participants = await listParticipants(exchange.id);
        if (participants.some((p) => p.owner === sub)) {
          return { ok: true, exchangeId: exchange.id, alreadyJoined: true };
        }
        if (participants.some((p) => p.email === email)) {
          return { ok: false, error: 'Someone already joined with this email. Sign in as them.' };
        }
        const participant = await client.models.Participant.create({
          exchangeId: exchange.id,
          name,
          city,
          email,
          owner: sub,
          excludedEmails: [],
        });
        if (participant.errors) return { ok: false, error: participant.errors.map((e) => e.message).join('; ') };
        return { ok: true, exchangeId: exchange.id, participantId: participant.data?.id };
      }

      case 'setExclusions': {
        const exchangeId = arg(event, 'exchangeId');
        const excludedEmails = argStringArray(event, 'excludedEmails')
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean);
        const participants = await listParticipants(exchangeId);
        const mine = participants.find((p) => p.owner === sub);
        if (!mine) return { ok: false, error: 'Join the game first.' };
        const invalid = excludedEmails.filter((e) => !participants.some((p) => p.email === e));
        if (invalid.length > 0) {
          return { ok: false, error: `These people are not in the game: ${invalid.join(', ')}` };
        }
        if (excludedEmails.length >= participants.length - 1) {
          return { ok: false, error: 'You ticked everyone. Untick someone so names can be picked.' };
        }
        const updated = await client.models.Participant.update({ id: mine.id, excludedEmails });
        if (updated.errors) return { ok: false, error: updated.errors.map((e) => e.message).join('; ') };
        return { ok: true, excludedEmails };
      }

      case 'removePlayer': {
        const exchangeId = arg(event, 'exchangeId');
        const participantId = arg(event, 'participantId');
        const exchange = await getExchange(exchangeId);
        if (!exchange) return { ok: false, error: 'No game found.' };
        if (exchange.hostOwner !== sub) return { ok: false, error: 'Only the host can remove a player.' };
        if (exchange.status === 'drawn') {
          return { ok: false, error: 'Names are picked already, so players can only leave by themselves.' };
        }
        const participants = await listParticipants(exchangeId);
        const target = participants.find((p) => p.id === participantId);
        if (!target) return { ok: false, error: 'That player is not in this game.' };
        await deleteWishlistOf(target.id);
        await client.models.Participant.delete({ id: target.id });
        return { ok: true };
      }

      case 'drawAssignments': {
        const exchangeId = arg(event, 'exchangeId');
        const exchange = await getExchange(exchangeId);
        if (!exchange) return { ok: false, error: 'No game found.' };
        if (exchange.hostOwner !== sub) return { ok: false, error: 'Only the host can pick names.' };
        const participants = await listParticipants(exchangeId);
        if (participants.length < 3) {
          return { ok: false, error: 'At least three people are needed to pick names.' };
        }
        const existing = await listAssignments(exchangeId);
        if (existing.length > 0 || exchange.status === 'drawn') {
          return { ok: false, error: 'Names are picked already.' };
        }
        const pairs = drawSecretSanta(toDrawPeople(participants));
        if (!pairs) {
          return { ok: false, error: 'These restrictions make a draw impossible, remove a ban.' };
        }
        const byId = new Map(participants.map((p) => [p.id, p]));
        for (const pair of pairs) {
          const giver = byId.get(pair.giverParticipantId)!;
          const receiver = byId.get(pair.receiverParticipantId)!;
          const created = await client.models.Assignment.create(
            assignmentFieldsFor(exchangeId, giver, receiver, 1),
          );
          if (created.errors) return { ok: false, error: created.errors.map((e) => e.message).join('; ') };
        }
        const statusUpdate = await client.models.Exchange.update({ id: exchangeId, status: 'drawn' });
        if (statusUpdate.errors) {
          return { ok: false, error: statusUpdate.errors.map((e) => e.message).join('; ') };
        }
        return { ok: true };
      }

      case 'leaveExchange': {
        const exchangeId = arg(event, 'exchangeId');
        const exchange = await getExchange(exchangeId);
        if (!exchange) return { ok: false, error: 'No game found.' };
        const participants = await listParticipants(exchangeId);
        const mine = participants.find((p) => p.owner === sub);
        if (!mine) return { ok: false, error: 'You are not in this game.' };

        const assignments = await listAssignments(exchangeId);
        const hadDraw = assignments.length > 0;
        const remaining = participants.filter((p) => p.id !== mine.id);

        // Compute the repair (or the plain removal) BEFORE deleting anything,
        // so an impossible repair leaves the game completely unchanged.
        let repair = null as ReturnType<typeof computeRepair> | null;
        if (hadDraw) {
          repair = computeRepair(
            mine.id,
            toDrawPeople(participants),
            assignments.map((row) => ({
              giverParticipantId: row.giverParticipantId,
              receiverParticipantId: row.receiverParticipantId,
            })),
          );
          if (!repair) {
            return { ok: false, error: 'These restrictions make a draw impossible, remove a ban.' };
          }
        }

        await deleteWishlistOf(mine.id);
        await client.models.Participant.delete({ id: mine.id });

        if (hadDraw && repair) {
          const byId = new Map(remaining.map((p) => [p.id, p]));
          for (const giverId of repair.deleteGiverParticipantIds) {
            const row = assignments.find((a) => a.giverParticipantId === giverId);
            if (row) await client.models.Assignment.delete({ id: row.id });
          }
          for (const change of repair.changes) {
            const row = assignments.find((a) => a.giverParticipantId === change.giverParticipantId);
            const receiver = byId.get(change.receiverParticipantId);
            if (!row || !receiver) continue;
            const updated = await client.models.Assignment.update({
              id: row.id,
              receiverParticipantId: receiver.id,
              receiverName: receiver.name,
              receiverCity: receiver.city ?? '',
              receiverEmail: receiver.email,
              revision: (row.revision ?? 1) + 1,
            });
            if (updated.errors) return { ok: false, error: updated.errors.map((e) => e.message).join('; ') };
          }
        }

        // Transfer the host role when the host drops out.
        if (exchange.hostOwner === mine.owner && remaining.length > 0) {
          const newHost = remaining[0];
          const transfer = await client.models.Exchange.update({
            id: exchangeId,
            hostOwner: newHost.owner,
          });
          if (transfer.errors) return { ok: false, error: transfer.errors.map((e) => e.message).join('; ') };
        }

        if (participants.length <= 1) {
          await client.models.Exchange.delete({ id: exchangeId });
        }
        return { ok: true };
      }

      case 'myAssignment': {
        const exchangeId = arg(event, 'exchangeId');
        const exchange = await getExchange(exchangeId);
        if (!exchange) return { ok: false, error: 'No game found.' };
        if (exchange.status !== 'drawn') {
          return {
            ok: true,
            drawn: false,
            isHost: exchange.hostOwner === sub,
            budgetAmount: exchange.budgetAmount,
            currency: exchange.currency,
          };
        }
        const assignments = await listAssignments(exchangeId);
        const mineRow = assignments.find((a) => (a.giverOwners ?? []).includes(sub));
        if (!mineRow) return { ok: false, error: 'You are not in this game.' };
        const wishlist = await listWishlist(mineRow.receiverParticipantId);
        return {
          ok: true,
          drawn: true,
          isHost: exchange.hostOwner === sub,
          revision: mineRow.revision,
          receiver: {
            name: mineRow.receiverName,
            city: mineRow.receiverCity,
            email: mineRow.receiverEmail,
          },
          wishlist: wishlistJson(wishlist),
          budgetAmount: exchange.budgetAmount,
          currency: exchange.currency,
        };
      }

      default:
        return { ok: false, error: 'Something went wrong. Try again.' };
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unexpected error.' };
  }
};
