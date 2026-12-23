import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { ROUTE_SEO_TABLE, SITE_ORIGIN } from './seoMetadata';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildRouteJsonLd(routePath: string, title: string, description: string, canonicalUrl: string): string {
  const segments = routePath.split('/').filter(Boolean);
  const breadcrumbItems: Array<Record<string, unknown>> = [
    {
      '@type': 'ListItem',
      position: 1,
      name: 'Home',
      item: `${SITE_ORIGIN}/`,
    },
  ];

  let acc = '';
  segments.forEach((seg, idx) => {
    acc += `/${seg}`;
    const entry = ROUTE_SEO_TABLE[acc];
    const label = entry ? entry.title.split('|')[0].trim() : seg.replace(/-/g, ' ');
    breadcrumbItems.push({
      '@type': 'ListItem',
      position: idx + 2,
      name: label,
      item: `${SITE_ORIGIN}${acc}`,
    });
  });

  const graph = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': ['Library', 'EducationalOrganization'],
        '@id': `${SITE_ORIGIN}/#library`,
        name: 'JRMSU Katipunan Campus Library',
        alternateName: [
          'JRMSU-KC Library',
          'Jose Rizal Memorial State University Katipunan Campus Library',
        ],
        url: `${SITE_ORIGIN}/`,
        email: 'katipunan.library@jrmsu.edu.ph',
        address: {
          '@type': 'PostalAddress',
          addressLocality: 'Katipunan',
          addressRegion: 'Zamboanga del Norte',
          postalCode: '7109',
          addressCountry: 'PH',
        },
        openingHours: 'Mo-Fr 07:00-19:00',
      },
      {
        '@type': 'WebPage',
        '@id': `${canonicalUrl}#webpage`,
        url: canonicalUrl,
        name: title,
        description,
        isPartOf: { '@id': `${SITE_ORIGIN}/#library` },
        inLanguage: 'en-PH',
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: breadcrumbItems,
      },
    ],
  };

  return JSON.stringify(graph);
}

function buildSemanticRootFallback(routePath: string, title: string, description: string): string {
  const heading = title.split('|')[0].trim();
  const navLinks = Object.entries(ROUTE_SEO_TABLE)
    .map(([href, meta]) => {
      const label = escapeHtml(meta.title.split('|')[0].trim());
      return `<li><a href="${escapeHtml(href)}">${label}</a></li>`;
    })
    .join('');

  return [
    '<div id="root">',
    '<main data-seo-prerender="true" style="max-width:760px;margin:2rem auto;padding:1.5rem;font-family:Inter,system-ui,sans-serif;color:#002B7F;line-height:1.6;">',
    `<h1 style="font-family:'Playfair Display',Georgia,serif;font-size:1.75rem;margin-bottom:0.75rem;">${escapeHtml(heading)} — JRMSU Katipunan Campus Library</h1>`,
    `<p>${escapeHtml(description)}</p>`,
    '<p>Jose Rizal Memorial State University (JRMSU) Katipunan Campus Library, Katipunan, Zamboanga del Norte 7109, Philippines. Open Monday to Friday, 7:00 AM to 7:00 PM. Contact: katipunan.library@jrmsu.edu.ph.</p>',
    `<nav aria-label="JRMSU Katipunan Campus Library Navigation" data-route="${escapeHtml(routePath)}"><ul>${navLinks}</ul></nav>`,
    '</main>',
    '</div>',
  ].join('');
}

function renderPublicRouteHtml(baseHtml: string, routePath: string, title: string, description: string): string {
  const canonicalUrl = routePath === '/' ? `${SITE_ORIGIN}/` : `${SITE_ORIGIN}${routePath}`;
  const safeTitle = escapeHtml(title);
  const safeDesc = escapeHtml(description);
  const safeCanonical = escapeHtml(canonicalUrl);
  const jsonLd = buildRouteJsonLd(routePath, title, description, canonicalUrl);

  let html = baseHtml;
  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`);
  html = html.replace(
    /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="description" content="${safeDesc}" />`,
  );
  html = html.replace(
    /<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/i,
    '<meta name="robots" content="index, follow" />',
  );
  html = html.replace(
    /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i,
    `<link rel="canonical" href="${safeCanonical}" />`,
  );
  html = html.replace(
    /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
    `<meta property="og:title" content="${safeTitle}" />`,
  );
  html = html.replace(
    /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
    `<meta property="og:description" content="${safeDesc}" />`,
  );
  html = html.replace(
    /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i,
    `<meta property="og:url" content="${safeCanonical}" />`,
  );
  html = html.replace(
    /<script\s+type="application\/ld\+json">[\s\S]*?<\/script>/i,
    `<script type="application/ld+json">${jsonLd}</script>`,
  );
  html = html.replace(
    /<div\s+id="root"\s*><\/div>/i,
    buildSemanticRootFallback(routePath, title, description),
  );
  return html;
}

function renderAdminHtml(baseHtml: string): string {
  let html = baseHtml;
  html = html.replace(
    /<title>[\s\S]*?<\/title>/i,
    '<title>Admin Portal | JRMSU Katipunan Campus Library</title>',
  );
  html = html.replace(
    /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
    '<meta name="description" content="Restricted administrative interface for JRMSU Katipunan Campus Library." />',
  );
  html = html.replace(
    /<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/i,
    '<meta name="robots" content="noindex, nofollow" />',
  );
  html = html.replace(/<link\s+rel="canonical"[^>]*>\s*/gi, '');
  html = html.replace(/<link\s+rel="sitemap"[^>]*>\s*/gi, '');
  html = html.replace(/<meta\s+property="og:[^"]*"[^>]*>\s*/gi, '');
  html = html.replace(/<script\s+type="application\/ld\+json">[\s\S]*?<\/script>\s*/gi, '');
  return html;
}

export function seoPrerenderPlugin(appMode: string = 'webpage'): Plugin {
  let outDir = 'dist';

  return {
    name: 'jrmsu-seo-prerender',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const indexPath = path.join(outDir, 'index.html');
      if (!fs.existsSync(indexPath)) {
        return;
      }
      const baseHtml = fs.readFileSync(indexPath, 'utf-8');

      if (appMode.trim().toLowerCase() === 'admin') {
        fs.writeFileSync(indexPath, renderAdminHtml(baseHtml), 'utf-8');
        fs.writeFileSync(
          path.join(outDir, 'robots.txt'),
          'User-agent: *\nDisallow: /\n',
          'utf-8',
        );
        const adminSitemap = path.join(outDir, 'sitemap.xml');
        if (fs.existsSync(adminSitemap)) {
          fs.unlinkSync(adminSitemap);
        }
        return;
      }

      for (const [routePath, meta] of Object.entries(ROUTE_SEO_TABLE)) {
        const rendered = renderPublicRouteHtml(baseHtml, routePath, meta.title, meta.description);
        if (routePath === '/') {
          fs.writeFileSync(indexPath, rendered, 'utf-8');
          continue;
        }
        const relDir = routePath.replace(/^\/+/, '');
        const targetDir = path.join(outDir, relDir);
        fs.mkdirSync(targetDir, { recursive: true });
        fs.writeFileSync(path.join(targetDir, 'index.html'), rendered, 'utf-8');
      }
    },
  };
}
