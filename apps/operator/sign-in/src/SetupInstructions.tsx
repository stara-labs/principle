import React, { useLayoutEffect, useRef, useState } from 'react';
import { encode } from 'uqr';
import { operatorTotp } from './authentication';
import styles from './OperatorAccess.module.css';

type SetupProps = { email: string; setupKey: string };

function setupUri(email: string, key: string) {
  // This identity service only serves staging. Keep the account distinct
  // from other entries for the same address in the operator's app.
  const issuer = encodeURIComponent('Principle Staging');
  const label = issuer + ':' + encodeURIComponent(email);
  const { algorithm, digits, period } = operatorTotp;
  return `otpauth://totp/${label}?secret=${key}&issuer=${issuer}&algorithm=${algorithm}&digits=${digits}&period=${period}`;
}

function drawCode(canvas: HTMLCanvasElement, email: string, key: string) {
  const context = canvas.getContext('2d');
  if (!context) return false;
  // A four-module quiet zone and black on white keep the symbol readable
  // independently of the interface theme. No image URL or remote renderer.
  const { data, size } = encode(setupUri(email, key), { border: 4, ecc: 'M' });
  const scale = 4;
  canvas.width = canvas.height = size * scale;
  context.scale(scale, scale);
  context.fillStyle = 'white';
  context.fillRect(0, 0, size, size);
  context.fillStyle = 'black';
  data.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) context.fillRect(x, y, 1, 1);
  }));
  return true;
}

function SetupInstructions({ email, setupKey }: SetupProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [scannable, setScannable] = useState(false);

  useLayoutEffect(() => {
    const surface = canvas.current;
    if (!surface) return;
    try {
      setScannable(drawCode(surface, email, setupKey));
    } catch {
      // The manual key remains usable if this browser cannot render the code.
      setScannable(false);
    }
    return () => { surface.width = 0; };
  }, [email, setupKey]);

  return <>
    <p className={styles.setup} id="setup-instructions">
      Set your phone’s clock to automatic. In your authenticator app, add a time-based account.
      {scannable ? ' Scan this QR code or enter the setup key below. Keep both private.' : ' Enter the setup key below and keep it private.'}
    </p>
    <canvas ref={canvas} className={styles.qr} hidden={!scannable} role="img" aria-label="Authenticator setup QR code" />
    <label htmlFor="setup-key">Setup key</label>
    <p id="setup">Use the newest key exactly as shown, without spaces or equals signs.</p>
    <textarea id="setup-key" value={setupKey} readOnly rows={3} spellCheck={false}
      autoComplete="off" autoCorrect="off" translate="no" aria-describedby="setup-instructions setup" />
  </>;
}

export { SetupInstructions };
