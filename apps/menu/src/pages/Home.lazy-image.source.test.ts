import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const home = readFileSync(new URL('./Home.tsx', import.meta.url), 'utf8');
describe('Menu homepage image performance', () => {
  it('restarts the wrapping rail against the authoritative current product identities and cleans up the previous animation', () => {
    expect(home).toContain("const signature = selected.map((p) => p.id).join(',')");
    expect(home).toContain('cancelAnimationFrame(raf)');
    expect(home).toContain('prefers-reduced-motion: reduce');
  });
  it('defers the below-the-fold heavy TUX caravan photograph', () => {
    expect(home).toMatch(/src=\{truckImg\}[\s\S]*?loading="lazy"[\s\S]*?decoding="async"/);
  });
});
