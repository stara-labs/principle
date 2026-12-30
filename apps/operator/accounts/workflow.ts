import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { accountStore, Viewer } from './accounts.repository.ts';
import type { providers } from './providers.ts';

type Services = { domain: string; change: Awaited<ReturnType<typeof accountStore>>; provider: ReturnType<typeof providers> };
type Input = Record<string, unknown>;
const reasons = new Set(['onboarding','support','security','reviewed']);
const refused = { status: 'unavailable' };
const neutral = { status: 'requested' };

function digest(value: string) {
  return createHash('sha256').update(value).digest();
}

async function claim({ change, provider }: Services, viewer: Viewer, input: Input) {
  const { password, code } = input;
  if (typeof password !== 'string' || password.length < 12 || password.length > 128 ||
      typeof code !== 'string' || !/^[a-zA-Z0-9_-]{32}$/.test(code)) return refused;
  const action = { recipient: viewer.email, attempt: randomUUID(), reason: 'onboarding' };
  const reserved = await change(viewer, { ...action, op: 'claim', challenge: digest(code) });
  if (!reserved || typeof reserved.actor !== 'string' ||
      (reserved.uid !== null && typeof reserved.uid !== 'string')) return refused;
  let uid: string;
  try {
    uid = await provider.enroll(viewer.email, reserved.uid, reserved.actor, password);
  } catch {
    await change(viewer, { ...action, op: 'setup_unknown' });
    throw new Error('Check tenant before recovery');
  }
  const stored = await change(viewer, { ...action, op: 'activated', label: uid });
  return stored ? { status: 'enrolling' } : refused;
}

async function reset({ change, provider }: Services, viewer: Viewer, recipient: string, op: 'forgot' | 'reset', reason = 'support', expected?: string) {
  if (!viewer.clientIp) return op === 'forgot' ? neutral : refused;
  const action = { recipient, attempt: randomUUID(), reason, expected };
  const result = await change(viewer, { ...action, op });
  if (!result || typeof result.uid !== 'string') return op === 'forgot' ? neutral : refused;
  let sent = false;
  try {
    await provider.reset(recipient, result.uid, viewer.clientIp);
    sent = true;
  } finally {
    await change(viewer, { ...action, op: sent ? 'reset_sent' : 'reset_unknown' });
  }
  return neutral;
}

type Decision = { recipient: string; reason: string; expected?: string; attempt: string };

function decision(domain: string, { recipient, reason, version }: Input): Decision | undefined {
  if (typeof recipient !== 'string' || !/^[a-z0-9._+-]{1,64}@[a-z0-9.-]+$/.test(recipient) ||
      !recipient.endsWith('@' + domain) || typeof reason !== 'string' || !reasons.has(reason)) return;
  if (version != null && (typeof version !== 'string' || !/^[a-f0-9-]{36}$/.test(version))) return;
  return { recipient, reason, expected: version ?? undefined, attempt: randomUUID() };
}

async function invite({ provider, change }: Services, viewer: Viewer, op: 'invite' | 'resend', name: unknown, action: Decision) {
  if (typeof name !== 'string' || !name.trim() || name.length > 80) return refused;
  const code = randomBytes(24).toString('base64url');
  if (!await change(viewer, { ...action, op, label: name.trim(), challenge: digest(code) })) return refused;
  const status = await provider.invite(action.recipient, code, action.attempt);
  if (!await change(viewer, { ...action, op: status })) return refused;
  return { status };
}

async function reopen({ change, provider }: Services, viewer: Viewer, action: Decision) {
  const review = await change(viewer, { ...action, op: 'review_renewal' });
  if (!review || typeof review.uid !== 'string') return refused;
  // An enrolled operator can still complete their first sign-in after the window.
  // Replacing that window would invalidate their already registered factor.
  if (!await provider.canReopen(action.recipient, review.uid)) return refused;
  const result = await change(viewer, { ...action, op: 'renew', label: review.uid });
  return result ? { status: 'updated' } : refused;
}

async function execute(services: Services, viewer: Viewer, input: Input) {
  const { op } = input;
  const { change } = services;
  if (op === 'claim') return claim(services, viewer, input);
  if (op === 'forgot') return reset(services, viewer, viewer.email, op).catch(() => neutral);
  if (op === 'list') return await change(viewer, { op, recipient: viewer.email, reason: 'system' }) ?? refused;
  const action = decision(services.domain, input);
  if (!action) return refused;
  switch (op) {
    case 'reset':
      return reset(services, viewer, action.recipient, op, action.reason, action.expected);
    case 'invite': case 'resend':
      return invite(services, viewer, op, input.name, action);
    case 'renew':
      return reopen(services, viewer, action);
    case 'withdraw': case 'cancel': case 'revoke': case 'suspend': case 'restore':
      return await change(viewer, { op, ...action }) ? { status: 'updated' } : refused;
    default:
      return refused;
  }
}

export { execute, digest };
export type { Services };
