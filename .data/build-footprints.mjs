import { loadNuxt, buildNuxt } from '@nuxt/kit';
import { resolve } from 'node:path';
process.env.NODE_ENV = 'production';
process.env.NUXT_BUILD_DIR = '.nuxt-footprints-validation';
const root = resolve('.output-footprints');
const nuxt = await loadNuxt({ cwd: process.cwd(), dev: false, overrides: { nitro: { rollupConfig: { maxParallelFileOps: 1 }, output: { dir: root, publicDir: root, serverDir: resolve(root, '_worker.js') } } } });
try { await buildNuxt(nuxt); } finally { await nuxt.close(); }
