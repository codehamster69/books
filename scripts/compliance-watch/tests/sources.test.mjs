import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  htmlToText,
  normalizeDate,
  parseHtmlLinks,
  parseJsonList,
  parsePageText,
} from '../lib/sources.mjs';

const news = {
  id: 'gstn-news',
  kind: 'json-list',
  itemsPath: 'data',
  idField: 'id',
  titleField: 'title',
  dateField: 'date',
  bodyField: 'content',
  tagField: 'module',
  linkTemplate: 'https://www.gst.gov.in/newsandupdates/read/{id}',
};

test('GST portal news feed becomes items with ISO dates and plain text', () => {
  const json = JSON.stringify({
    data: [
      {
        id: 694,
        title: 'Advisory on amendment of PPoB',
        date: '01/12/2026',
        module: 'Registration',
        content:
          '<p>Login &amp; click <strong>Services</strong></p><ol><li>Step one</li></ol>',
      },
    ],
  });
  assert.deepEqual(parseJsonList(news, json), [
    {
      id: '694',
      title: 'Advisory on amendment of PPoB',
      date: '2026-12-01',
      url: 'https://www.gst.gov.in/newsandupdates/read/694',
      tag: 'Registration',
      body: 'Login & click Services\nStep one',
    },
  ]);
  assert.throws(() => parseJsonList(news, '{"oops":1}'), /Expected a list/);
});

test('page links resolve, dedupe to the longest label and skip ignored text', () => {
  const source = {
    url: 'https://www.gstcouncil.gov.in/',
    linkPattern: '\\.pdf$',
    ignoreTextPattern: 'vacancy',
  };
  const html = `
    <a href="/files/press.pdf">English</a>
    <a href='/files/press.pdf'>Recommendations of the 57th Meeting</a>
    <a href="https://other.example/a.pdf">Vacancy circular</a>
    <a href="/about">About</a>
    <a href="javascript:void(0)">x</a>`;
  assert.deepEqual(parseHtmlLinks(source, html), [
    {
      id: 'https://www.gstcouncil.gov.in/files/press.pdf',
      title: 'Recommendations of the 57th Meeting',
      date: '',
      url: 'https://www.gstcouncil.gov.in/files/press.pdf',
      tag: '',
      body: '',
    },
  ]);
});

test('page text ignores "last updated" stamps but not real changes', () => {
  const source = {
    name: 'Returns tool page',
    url: 'https://www.gst.gov.in/download/returns',
  };
  const filler =
    '<p>' + 'Download the offline tool to prepare returns. '.repeat(6) + '</p>';
  const page = (version, updated) =>
    `<html><script>var x=1</script><h1>Returns Offline Tool Version ${version}</h1>${filler}<footer>Site Last Updated on ${updated}</footer></html>`;
  const [a] = parsePageText(source, page('V3.2.4', '29-11-2026'));
  const [b] = parsePageText(source, page('V3.2.4', '30-11-2026'));
  const [c] = parsePageText(source, page('V3.2.5', '30-11-2026'));
  assert.equal(a.id, b.id);
  assert.notEqual(a.id, c.id);
  assert.ok(!a.body.includes('var x'));
  assert.throws(
    () => parsePageText(source, '<html>blocked</html>'),
    /almost no text/
  );
});

test('helpers', () => {
  assert.equal(normalizeDate('26-11-2026'), '2026-11-26');
  assert.equal(normalizeDate('2026-11-26'), '2026-11-26');
  assert.equal(htmlToText('a&#8211;b&nbsp;c<br>d'), 'a–b c\nd');
});
