import { readFileSync } from 'node:fs';
import { chooseAction } from './policy.mjs';

const config = JSON.parse(readFileSync(new URL('../game/data/rules.json', import.meta.url)));
export const act = (view) => chooseAction(config, view);
