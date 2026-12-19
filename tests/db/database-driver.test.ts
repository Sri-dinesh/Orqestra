// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { isNeonDatabaseUrl } from '@/db';

describe('isNeonDatabaseUrl', () => {
  it('recognizes Neon pooler hosts', () => {
    expect(
      isNeonDatabaseUrl(
        'postgresql://user:pass@ep-example-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require'
      )
    ).toBe(true);
    expect(isNeonDatabaseUrl('postgresql://user:pass@ep-example.neon.tech/neondb')).toBe(true);
  });

  it('treats localhost / loopback / docker hosts as local', () => {
    expect(isNeonDatabaseUrl('postgresql://postgres@127.0.0.1:55432/orqestra_drizzle')).toBe(false);
    expect(isNeonDatabaseUrl('postgresql://postgres@localhost:5432/orqestra')).toBe(false);
    expect(isNeonDatabaseUrl('postgresql://postgres@db:5432/orqestra')).toBe(false);
  });

  it('is false for unparseable URLs instead of throwing', () => {
    expect(isNeonDatabaseUrl('not-a-url')).toBe(false);
  });
});
