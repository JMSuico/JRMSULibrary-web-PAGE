export const SITE_ORIGIN = 'https://page.jrmsukc-library.online';

export interface RouteSeoMeta {
  title: string;
  description: string;
  canonicalPath: string;
  canonicalUrl: string;
  robots: 'index, follow' | 'noindex, nofollow';
}

type RouteSeoEntry = Omit<RouteSeoMeta, 'canonicalPath' | 'canonicalUrl' | 'robots'>;

const CRAWLER_USER_AGENT_PATTERN =
  /googlebot|google-inspectiontool|adsbot-google|bingbot|slurp|duckduckbot|baiduspider|yandexbot|applebot|facebookexternalhit|twitterbot|linkedinbot/i;

export const ROUTE_SEO_TABLE: Record<string, RouteSeoEntry> = {
  '/': {
    title: 'JRMSU Library | Katipunan Campus',
    description:
      'Official website of the Jose Rizal Memorial State University Katipunan Campus Library: books, e-resources, online library services, and Dr. Rizal AI.',
  },
  '/about': {
    title: 'About Us | JRMSU Katipunan Campus Library',
    description:
      'Learn about the mission, vision, history, and academic support role of the Jose Rizal Memorial State University Katipunan Campus Library.',
  },
  '/services': {
    title: 'Library Services | JRMSU Katipunan Campus Library',
    description:
      'Explore circulation, reference assistance, digital literacy, research support, and online services offered by JRMSU Katipunan Campus Library.',
  },
  '/administration': {
    title: 'Library Administration | JRMSU Katipunan Campus Library',
    description:
      'Meet the library administration and leadership team guiding academic resources and campus library operations at JRMSU Katipunan.',
  },
  '/personnel': {
    title: 'Library Personnel | JRMSU Katipunan Campus Library',
    description:
      'Directory of librarians, support staff, and student assistants serving the Jose Rizal Memorial State University Katipunan Campus Library.',
  },
  '/collection': {
    title: 'Library Collection | JRMSU Katipunan Campus Library',
    description:
      'Browse the complete JRMSU Katipunan Campus Library collection including print books, online databases, local archives, and research references.',
  },
  '/collection/newly-acquired': {
    title: 'Newly Acquired Books | JRMSU Katipunan Campus Library',
    description:
      'Discover the latest book acquisitions, recent academic titles, and new library additions at JRMSU Katipunan Campus Library.',
  },
  '/collection/local-books': {
    title: 'Local Books Collection | JRMSU Katipunan Campus Library',
    description:
      'Search local print books, Filipiniana titles, and campus-held reference materials at JRMSU Katipunan Campus Library.',
  },
  '/collection/online': {
    title: 'Online E-Resources | JRMSU Katipunan Campus Library',
    description:
      'Access subscribed e-journals, e-books, digital databases, and open-access academic portals curated by JRMSU Katipunan Campus Library.',
  },
  '/collection/external-libraries': {
    title: 'External Libraries | JRMSU Katipunan Campus Library',
    description:
      'Connect with partner academic libraries, institutional repositories, and external research networks beyond JRMSU Katipunan Campus.',
  },
  '/collection/union-opac': {
    title: 'Union OPAC | JRMSU Katipunan Campus Library',
    description:
      'Search the JRMSU system-wide Union Online Public Access Catalog across campus libraries for books, theses, and serials.',
  },
  '/collection/research-references': {
    title: 'Research References | JRMSU Katipunan Campus Library',
    description:
      'Find theses, dissertations, citation guides, and curated academic research references at JRMSU Katipunan Campus Library.',
  },
  '/physical-setup': {
    title: 'Physical Setup & Facilities | JRMSU Katipunan Campus Library',
    description:
      'View reading zones, study areas, computer stations, and physical floor facilities at the JRMSU Katipunan Campus Library.',
  },
};

const ADMIN_SEO_ENTRY: RouteSeoEntry = {
  title: 'Admin Portal | JRMSU Katipunan Campus Library',
  description: 'Restricted administrative interface for JRMSU Katipunan Campus Library.',
};

const normalizePathname = (pathname: string): string => {
  const trimmed = pathname.trim();
  if (!trimmed || trimmed === '/') {
    return '/';
  }
  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeadingSlash.replace(/\/+$/, '') || '/';
};

const hasOwnRoute = (path: string): boolean =>
  Object.prototype.hasOwnProperty.call(ROUTE_SEO_TABLE, path);

export const resolveRouteSeo = (pathname: string): RouteSeoMeta => {
  const normalized = normalizePathname(pathname);

  if (normalized === '/admin' || normalized.startsWith('/admin/')) {
    return {
      title: ADMIN_SEO_ENTRY.title,
      description: ADMIN_SEO_ENTRY.description,
      canonicalPath: normalized,
      canonicalUrl: `${SITE_ORIGIN}${normalized}`,
      robots: 'noindex, nofollow',
    };
  }

  const canonicalPath = hasOwnRoute(normalized) ? normalized : '/';
  const entry = ROUTE_SEO_TABLE[canonicalPath];

  return {
    title: entry.title,
    description: entry.description,
    canonicalPath,
    canonicalUrl: `${SITE_ORIGIN}${canonicalPath}`,
    robots: 'index, follow',
  };
};

export const isSearchEngineCrawler = (userAgent?: string): boolean => {
  const agent = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  return CRAWLER_USER_AGENT_PATTERN.test(agent);
};

const setHeadAttribute = (
  selector: string,
  tagName: 'meta' | 'link',
  identityAttr: 'name' | 'property' | 'rel',
  identityValue: string,
  valueAttr: 'content' | 'href',
  value: string,
): void => {
  const existing = document.head.querySelector(selector);
  if (existing) {
    existing.setAttribute(valueAttr, value);
    return;
  }

  const element = document.createElement(tagName);
  element.setAttribute(identityAttr, identityValue);
  element.setAttribute(valueAttr, value);
  document.head.appendChild(element);
};

export const applyRouteSeo = (pathname: string): RouteSeoMeta => {
  const meta = resolveRouteSeo(pathname);

  if (typeof document !== 'undefined') {
    document.title = meta.title;

    if (document.head) {
      setHeadAttribute('meta[name="description"]', 'meta', 'name', 'description', 'content', meta.description);
      setHeadAttribute('meta[name="robots"]', 'meta', 'name', 'robots', 'content', meta.robots);
      setHeadAttribute('link[rel="canonical"]', 'link', 'rel', 'canonical', 'href', meta.canonicalUrl);
      setHeadAttribute('meta[property="og:title"]', 'meta', 'property', 'og:title', 'content', meta.title);
      setHeadAttribute(
        'meta[property="og:description"]',
        'meta',
        'property',
        'og:description',
        'content',
        meta.description,
      );
      setHeadAttribute('meta[property="og:url"]', 'meta', 'property', 'og:url', 'content', meta.canonicalUrl);
    }
  }

  return meta;
};
