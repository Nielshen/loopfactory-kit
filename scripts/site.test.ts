import { expect, test } from 'bun:test';
import { HtmlValidate } from 'html-validate';

const page = await Bun.file(new URL('../site/index.html', import.meta.url)).text();

test('site/index.html is valid HTML', async () => {
  const validator = new HtmlValidate({
    extends: ['html-validate:recommended', 'html-validate:document'],
    rules: {
      // Formatting choices, not validity.
      'doctype-style': 'off',
      'void-style': 'off',
      'long-title': 'off',
      // Same-origin files need no SRI; anything cross-origin still does.
      'require-sri': ['error', { target: 'crossorigin' }],
    },
  });
  const report = await validator.validateString(page, 'site/index.html');
  const messages = report.results.flatMap((result) =>
    result.messages.map((m) => `${m.line}:${m.column} ${m.ruleId}: ${m.message}`),
  );
  expect(messages).toEqual([]);
});

// The maintainer's profile is the one allowed link outside github.com.
const AUTHOR_LINK = 'https://www.linkedin.com/in/niels-hensler';

test('site/index.html loads nothing external and links only to github.com and the author', () => {
  const urls = page.match(/(?:https?:)?\/\/[^\s"'<>)]+/g) ?? [];
  const foreign = urls.filter(
    (url) => !url.startsWith('https://github.com/') && url !== AUTHOR_LINK,
  );
  expect(foreign).toEqual([]);
  // The author link is a plain link, never a loaded resource.
  expect(page).not.toMatch(/(?:src|href)="https:\/\/www\.linkedin\.com[^"]*"[^>]*rel="(?:stylesheet|preload|icon)"/);
});
