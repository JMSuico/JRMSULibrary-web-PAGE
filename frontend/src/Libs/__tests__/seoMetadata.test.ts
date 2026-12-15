import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveRouteSeo,
  isSearchEngineCrawler,
} from '../seoMetadata.ts';

const FRONTEND_ROOT = path.resolve(import.meta.dirname, '../../..');

describe('SEO metadata & crawler resolution', () => {
  it('resolves root route metadata with indexable robots and canonical URL', () => {
    const seo = resolveRouteSeo('/');
    assert.equal(seo.canonicalUrl, 'https://page.jrmsukc-library.online/');
    assert.equal(seo.robots, 'index, follow');
    assert.equal(typeof seo.title, 'string');
    assert.ok(seo.title.trim().length > 0, 'title must be non-empty');
    assert.equal(typeof seo.description, 'string');
    assert.ok(seo.description.trim().length > 0, 'description must be non-empty');
  });

  it('resolves distinct canonical URLs, titles, and descriptions for collection sub-routes', () => {
    const rootSeo = resolveRouteSeo('/');
    const collectionSeo = resolveRouteSeo('/collection');
    const localBooksSeo = resolveRouteSeo('/collection/local-books/');

    assert.equal(
      collectionSeo.canonicalUrl,
      'https://page.jrmsukc-library.online/collection',
    );
    assert.equal(
      localBooksSeo.canonicalUrl,
      'https://page.jrmsukc-library.online/collection/local-books',
    );
    assert.notEqual(collectionSeo.canonicalUrl, localBooksSeo.canonicalUrl);
    assert.notEqual(collectionSeo.title, localBooksSeo.title);
    assert.notEqual(collectionSeo.description, localBooksSeo.description);
    assert.notEqual(collectionSeo.title, rootSeo.title);
    assert.notEqual(localBooksSeo.title, rootSeo.title);
    assert.notEqual(collectionSeo.description, rootSeo.description);
    assert.notEqual(localBooksSeo.description, rootSeo.description);
  });

  it('marks admin routes as noindex, nofollow', () => {
    const adminLoginSeo = resolveRouteSeo('/admin/login');
    const adminBooksSeo = resolveRouteSeo('/admin/books');

    assert.equal(adminLoginSeo.robots, 'noindex, nofollow');
    assert.equal(adminBooksSeo.robots, 'noindex, nofollow');
  });

  it('detects search engine crawlers and excludes standard browsers and empty strings', () => {
    assert.equal(
      isSearchEngineCrawler(
        'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      ),
      true,
    );
    assert.equal(isSearchEngineCrawler('Google-InspectionTool'), true);
    assert.equal(isSearchEngineCrawler('bingbot/2.0'), true);
    assert.equal(
      isSearchEngineCrawler(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      ),
      false,
    );
    assert.equal(isSearchEngineCrawler(''), false);
  });

  it('configures frontend/index.html with verified Google tag, structured data, and noscript fallback', () => {
    const indexHtmlPath = path.join(FRONTEND_ROOT, 'index.html');
    const html = fs.readFileSync(indexHtmlPath, 'utf-8');

    assert.ok(
      html.includes(
        '<meta name="google-site-verification" content="ppGYyEWU_DEtNdqpEgKn7sCDOjLsRBwdRz-hKOXuBTc" />',
      ),
      'index.html must include the verified Google site verification meta tag',
    );
    assert.equal(
      html.includes('content="google2d437595507846a0"'),
      false,
      'index.html must not contain the stale google2d437595507846a0 verification token',
    );
    assert.ok(
      html.includes('application/ld+json'),
      'index.html must include JSON-LD structured data',
    );
    assert.ok(
      html.includes('<noscript>'),
      'index.html must include a <noscript> fallback',
    );
  });

  it('includes collection sub-routes in frontend/public/sitemap.xml', () => {
    const sitemapPath = path.join(FRONTEND_ROOT, 'public', 'sitemap.xml');
    const sitemap = fs.readFileSync(sitemapPath, 'utf-8');

    assert.ok(
      sitemap.includes(
        '<loc>https://page.jrmsukc-library.online/collection/local-books</loc>',
      ),
      'sitemap.xml must include /collection/local-books',
    );
    assert.ok(
      sitemap.includes(
        '<loc>https://page.jrmsukc-library.online/collection/research-references</loc>',
      ),
      'sitemap.xml must include /collection/research-references',
    );
  });
});
