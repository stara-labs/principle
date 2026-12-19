import React from 'react';
import { createRoot } from 'react-dom/client';
import { SessionCountdown } from '../../../../apps/web/src/SessionCountdown';

type Result = Awaited<ReturnType<React.ComponentProps<typeof SessionCountdown>['source']['read']>>;
const calls: { kind: string; resolve: (value: Result) => void }[] = [];
const request = (kind: string) => new Promise<Result>(resolve => calls.push({ kind, resolve }));
const source = { read: () => request('read'), continueSession: () => request('write') };
Object.assign(window, { calls });
const host = document.createElement('div');
document.body.append(host);
createRoot(host).render(<SessionCountdown source={source} />);
