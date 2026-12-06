/**
 * İtiraf metinleri için içerik güvenliği & kişisel veri (PII) doğrulama motoru:
 * - Telefon numarası, e-posta, 11 haneli T.C. kimlik numarası, URL ve @kullanıcı ifşasını engeller
 * - Ağır hakaret / küfür kalıplarını engeller
 */

const PHONE_REGEX = /(?:\+?90[\s.-]?)?(?:0?5\d{2}|[2-4]\d{2})[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}/;
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const TCKN_REGEX = /\b[1-9]\d{10}\b/;
const URL_REGEX = /(https?:\/\/|www\.)\S+/i;
const HANDLE_REGEX = /(^|\s)@[a-zA-Z0-9_.]{3,}/;

// Ağır hakaret / küfür kökleri (tam kelime veya birleşik kalıp kontrolü)
const BLOCKED_TERMS = [
  'amk',
  'aq',
  'orospu',
  'piç',
  'pic',
  'siktir',
  'sikim',
  'sikeyim',
  'yarrak',
  'götveren',
  'gotveren',
  'kahpe',
  'ibne',
  'pezevenk',
  'ananı',
  'anani',
];

export interface ContentFilterResult {
  valid: boolean;
  reason?: string;
}

export function validateConfessionContent(rawText: string): ContentFilterResult {
  const text = (rawText || '').trim();
  if (text.length < 10) {
    return { valid: false, reason: 'İtiraf en az 10 karakter olmalıdır.' };
  }
  if (text.length > 1000) {
    return { valid: false, reason: 'İtiraf en fazla 1000 karakter olabilir.' };
  }

  if (PHONE_REGEX.test(text)) {
    return {
      valid: false,
      reason: 'Kişisel veri güvenliği gereği itiraflarda telefon numarası paylaşılamaz.',
    };
  }
  if (EMAIL_REGEX.test(text)) {
    return {
      valid: false,
      reason: 'Kişisel veri güvenliği gereği itiraflarda e-posta adresi paylaşılamaz.',
    };
  }
  if (TCKN_REGEX.test(text)) {
    return {
      valid: false,
      reason: 'Kişisel veri güvenliği gereği itiraflarda kimlik/hesap numarası paylaşılamaz.',
    };
  }
  if (URL_REGEX.test(text) || HANDLE_REGEX.test(text)) {
    return {
      valid: false,
      reason: 'İfşa ve spam koruması gereği itiraflarda bağlantı (URL) veya @kullanıcı adı paylaşılamaz.',
    };
  }

  const normalized = text
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[^a-z0-9\s]/g, ' ');

  const words = normalized.split(/\s+/).filter(Boolean);
  for (const term of BLOCKED_TERMS) {
    const normalizedTerm = term
      .replace(/ı/g, 'i')
      .replace(/ğ/g, 'g')
      .replace(/ü/g, 'u')
      .replace(/ş/g, 's')
      .replace(/ö/g, 'o')
      .replace(/ç/g, 'c');
    if (words.some((w) => w === normalizedTerm || (normalizedTerm.length >= 4 && w.startsWith(normalizedTerm)))) {
      return {
        valid: false,
        reason: 'İtirafınız topluluk kurallarına aykırı argo/hakaret ifadesi içerdiği için reddedildi.',
      };
    }
  }

  return { valid: true };
}
