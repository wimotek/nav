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
