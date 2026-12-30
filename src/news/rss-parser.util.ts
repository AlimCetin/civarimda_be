export interface ParsedFeedItem {
  title: string;
  link: string;
  summary: string;
  guid: string;
  sourceName: string;
  imageUrl: string | null;
  publishedAt: Date | null;
}

const PRIVATE_HOST_REGEX =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|::1|fc|fd|fe80|172\.(1[6-9]|2\d|3[01])\.)/i;

/**
 * SSRF koruması: Yalnızca genel internetteki http/https URL'lere izin verir; iç ağ ve özel IP'leri engeller.
 */
export function isSafePublicFeedUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    if (!hostname || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
      return false;
    }
    if (PRIVATE_HOST_REGEX.test(hostname)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec) || 32))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16) || 32));
}

export function stripHtml(input: string): string {
  return decodeHtmlEntities(input)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(block: string, tag: string): string {
  const regex = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = block.match(regex);
  return match ? match[1].trim() : '';
}

function extractAttr(block: string, tag: string, attr: string): string | null {
  const regex = new RegExp(`<${tag}[^>]*\\s${attr}=["']([^"']+)["'][^>]*>`, 'i');
  const match = block.match(regex);
  return match ? match[1].trim() : null;
}

/**
 * RSS 2.0 ve Atom XML akışlarını harici bağımlılık olmadan, XSS-güvenli biçimde ayrıştırır.
 */
export function parseRssOrAtomXml(xml: string, fallbackSourceName: string): ParsedFeedItem[] {
  const items: ParsedFeedItem[] = [];
  if (!xml || typeof xml !== 'string') return items;

  const rssMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  const atomMatches = rssMatches.length === 0 ? xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [] : [];
  const blocks = rssMatches.length > 0 ? rssMatches : atomMatches;

  for (const block of blocks.slice(0, 25)) {
    const rawTitle = extractTag(block, 'title');
    const title = stripHtml(rawTitle).slice(0, 250);
    if (!title || title.length < 6) continue;

    let link = stripHtml(extractTag(block, 'link'));
    if (!link) {
      link = extractAttr(block, 'link', 'href') || '';
    }
    if (!link || !/^https?:\/\//i.test(link)) continue;

    const rawDesc =
      extractTag(block, 'description') ||
      extractTag(block, 'summary') ||
      extractTag(block, 'content') ||
      extractTag(block, 'media:description');
    const summary = stripHtml(rawDesc).slice(0, 480);

    const guid = stripHtml(extractTag(block, 'guid') || extractTag(block, 'id')) || link;
    const rawSource = stripHtml(extractTag(block, 'source'));
    const sourceName = (rawSource || fallbackSourceName).slice(0, 140);

    const pubDateStr = stripHtml(
      extractTag(block, 'pubDate') || extractTag(block, 'published') || extractTag(block, 'updated'),
    );
    const parsedDate = pubDateStr ? new Date(pubDateStr) : null;
    const publishedAt =
      parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : new Date();

    const imageUrl =
      extractAttr(block, 'media:content', 'url') ||
      extractAttr(block, 'media:thumbnail', 'url') ||
      extractAttr(block, 'enclosure', 'url') ||
      null;

    items.push({
      title,
      link: link.slice(0, 990),
      summary: summary || title,
      guid,
      sourceName,
      imageUrl: imageUrl && /^https?:\/\//i.test(imageUrl) ? imageUrl.slice(0, 490) : null,
      publishedAt,
    });
  }

  return items;
}

export function isTelegramChannelUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    return host === 't.me' || host === 'www.t.me' || host === 'telegram.me';
  } catch {
    return false;
  }
}

export function normalizeTelegramChannelUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  const parts = parsed.pathname.split('/').filter(Boolean);
  const channel = parts[0] === 's' ? parts[1] : parts[0];
  if (!channel) {
    return rawUrl.trim();
  }
  return `https://t.me/s/${channel}`;
}

export function isYouTubeChannelUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    return (
      (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com') &&
      !parsed.pathname.startsWith('/feeds/videos.xml')
    );
  } catch {
    return false;
  }
}

/**
 * Herkese açık Telegram kanalı (`t.me/s/<kanal>`) HTML çıktısını XSS-güvenli biçimde ayrıştırır.
 */
export function parseTelegramChannelHtml(
  html: string,
  fallbackSourceName: string,
): ParsedFeedItem[] {
  const items: ParsedFeedItem[] = [];
  if (!html || typeof html !== 'string') return items;

  const blocks = html.split('<div class="tgme_widget_message_wrap').slice(1);
  for (const block of blocks.slice(-20).reverse()) {
    const postMatch = block.match(/data-post="([^"]+)"/i);
    if (!postMatch) continue;
    const dataPost = postMatch[1].trim();
    const link = `https://t.me/${dataPost}`;

    const textMatch = block.match(
      /<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
    );
    const cleanedText = textMatch ? stripHtml(textMatch[1]) : '';
    if (!cleanedText || cleanedText.length < 10) continue;

    const firstLine = cleanedText.split(/(?<=[.!?])\s+|\n/)[0] || cleanedText;
    const title = firstLine.slice(0, 140).trim();
    const summary = cleanedText.slice(0, 480).trim();

    const dateMatch = block.match(/<time[^>]*datetime="([^"]+)"/i);
    const parsedDate = dateMatch ? new Date(dateMatch[1]) : null;
    const publishedAt =
      parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : new Date();

    const photoMatch = block.match(
      /tgme_widget_message_photo_wrap[^>]*style="[^"]*background-image:url\('([^']+)'\)/i,
    );
    const imageUrl =
      photoMatch && /^https?:\/\//i.test(photoMatch[1]) ? photoMatch[1] : null;

    items.push({
      title,
      link,
      summary,
      guid: link,
      sourceName: fallbackSourceName.slice(0, 140),
      imageUrl,
      publishedAt,
    });
  }

  return items;
}
