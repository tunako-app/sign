import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// `npm run shots`: the browser walk of test/live.shot.ts (needs the platform stack, the sealer, and `npm run build`).
export default defineConfig({
  plugins: [
    swc.vite({
      jsc: {
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
        target: 'es2022',
      },
    }),
  ],
  test: { include: ['test/live.shot.ts'], testTimeout: 240000, hookTimeout: 60000 },
});
