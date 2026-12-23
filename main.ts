// Archipelago Alpha Desk — sandbox entrypoint for predicted-stocks-week-01.
// The make.fun sandbox is network-isolated and takes no secrets: this program
// only copies the bind-by-receipt file PREDICTED.json to /output, byte for
// byte, twice-verified by the grader. Live trading runs on the entrant's own
// machine (bot.mjs) against predicted.gg across the five NYSE sessions;
// make.fun scores the signed window snapshot it reads from predicted.gg.

import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const src = join(BOT_DIR, 'PREDICTED.json');
const parsed = JSON.parse(readFileSync(src, 'utf8')) as {
  handle?: string;
  order?: { client_order_id?: string };
  receipt?: { signature?: string };
};
if (!parsed.handle || !parsed.order?.client_order_id?.startsWith('mf1:')
    || !parsed.receipt?.signature) {
  console.error('PREDICTED.json is missing handle, bind nonce, or receipt signature');
  process.exit(1);
}
mkdirSync(OUTPUT_DIR, { recursive: true });
copyFileSync(src, join(OUTPUT_DIR, 'PREDICTED.json'));
console.log(`bound agent ${parsed.handle} via ${parsed.order.client_order_id}`);
