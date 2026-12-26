export type DocumentTitlePage = 'portal' | 'profile' | 'tools' | 'admin' | 'setup' | 'drop_share';

export interface FormatDocumentTitleInput {
  siteName?: string | null;
  siteTagline?: string | null;
  page?: DocumentTitlePage;
  profileUsername?: string | null;
  customDomain?: string | null;
}

/**
 * Formats the browser tab <title> dynamically based on configured site name/tagline and active route.
 */
export function formatDocumentTitle(input: FormatDocumentTitleInput): string {
  const name = (input.siteName || '').trim() || 'nav';
  const tagline = (input.siteTagline || '').trim();
  const page = input.page || 'portal';

  switch (page) {
    case 'admin':
      return `管理后台 · ${name}`;
    case 'tools':
      return `导入导出 · ${name}`;
    case 'setup':
      return `初始化向导 · ${name}`;
    case 'drop_share':
      return `远程投递分享 · ${name}`;
    case 'profile': {
      const subject = (input.profileUsername || input.customDomain || '').trim();
      return subject ? `${subject} · ${name}` : `公开导航 · ${name}`;
    }
    case 'portal':
    default:
      return tagline ? `${name} — ${tagline}` : name;
  }
}

export function escapeHtmlAttr(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function resolvePageFromPath(pathname: string): {
  page: DocumentTitlePage;
  profileUsername: string;
} {
  const clean = String(pathname || '/').split('?')[0].split('#')[0] || '/';
  if (clean === '/admin' || clean.startsWith('/admin/')) {
    return { page: 'admin', profileUsername: '' };
  }
  if (clean === '/tools' || clean.startsWith('/tools/')) {
    return { page: 'tools', profileUsername: '' };
  }
  if (clean === '/setup' || clean.startsWith('/setup/')) {
    return { page: 'setup', profileUsername: '' };
  }
  if (clean.startsWith('/d/')) {
    return { page: 'drop_share', profileUsername: '' };
  }
  if (clean.startsWith('/u/')) {
    const username = decodeURIComponent(clean.slice(3).split('/')[0] || '').trim();
    return { page: 'profile', profileUsername: username };
  }
  return { page: 'portal', profileUsername: '' };
}

function replaceMetaTag(html: string, attr: 'name' | 'property', key: string, content: string): string {
  const escapedContent = escapeHtmlAttr(content);
  const re = new RegExp(`<meta\\s+[^>]*${attr}=["']${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>`, 'i');
  const nextTag = `<meta ${attr}="${key}" content="${escapedContent}" />`;
  if (re.test(html)) {
    return html.replace(re, nextTag);
  }
  return html.replace('</head>', `    ${nextTag}\n  </head>`);
}

/**
 * Injects live site_name and site_tagline into HTML <title> and mobile/social meta tags
 * so mobile browsers, WebViews, home-screen shortcuts, and share cards match settings before JS runs.
 */
export function injectSiteMetaIntoHtml(
  html: string,
  input: { siteName?: string | null; siteTagline?: string | null; requestPath?: string | null },
): string {
  const name = (input.siteName || '').trim() || 'nav';
  const tagline = (input.siteTagline || '').trim();
  const route = resolvePageFromPath(input.requestPath || '/');
  const fullTitle = formatDocumentTitle({
    siteName: name,
    siteTagline: tagline,
    page: route.page,
    profileUsername: route.profileUsername,
  });

  let out = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlAttr(fullTitle)}</title>`);
  out = replaceMetaTag(out, 'name', 'application-name', name);
  out = replaceMetaTag(out, 'name', 'apple-mobile-web-app-title', name);
  out = replaceMetaTag(out, 'property', 'og:site_name', name);
  out = replaceMetaTag(out, 'property', 'og:title', fullTitle);
  out = replaceMetaTag(out, 'name', 'twitter:title', fullTitle);

  if (tagline) {
    out = replaceMetaTag(out, 'name', 'description', tagline);
    out = replaceMetaTag(out, 'property', 'og:description', tagline);
    out = replaceMetaTag(out, 'name', 'twitter:description', tagline);
  }
  return out;
}

