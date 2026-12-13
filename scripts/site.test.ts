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

test('site/index.html loads nothing external and links only to github.com', () => {
  const urls = page.match(/(?:https?:)?\/\/[^\s"'<>)]+/g) ?? [];
  const foreign = urls.filter((url) => !url.startsWith('https://github.com/'));
  expect(foreign).toEqual([]);
});
