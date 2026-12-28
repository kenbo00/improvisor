// Lets `node --test` load the app's plain .js modules the way Vite does:
// "@/..." means src/..., and an import may leave out the ".js" ending.
import { register } from 'node:module';

register('./alias-loader.mjs', import.meta.url);
