/** Owner-provided public destinations; never render a placeholder as a link. */
export function publicHttpsLink(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function getPublicLinks() {
  return {
    supportPhone: publicPhoneLink(import.meta.env.VITE_PUBLIC_SUPPORT_PHONE),
    instagram: publicHttpsLink(import.meta.env.VITE_INSTAGRAM_URL),
    channels: [
      { label: "YouTube", href: publicHttpsLink(import.meta.env.VITE_YOUTUBE_URL) },
      { label: "Facebook", href: publicHttpsLink(import.meta.env.VITE_FACEBOOK_URL) },
      { label: "네이버 블로그", href: publicHttpsLink(import.meta.env.VITE_NAVER_BLOG_URL) },
      { label: "App Store", href: publicHttpsLink(import.meta.env.VITE_APP_STORE_URL) },
      { label: "Google Play", href: publicHttpsLink(import.meta.env.VITE_GOOGLE_PLAY_URL) },
    ].filter((link): link is { label: string; href: string } => !!link.href),
    contact: publicHttpsLink(import.meta.env.VITE_CONTACT_URL),
    terms: publicHttpsLink(import.meta.env.VITE_TERMS_URL) ?? "/policies?policy=terms",
    privacy: publicHttpsLink(import.meta.env.VITE_PRIVACY_URL) ?? "/policies?policy=privacy",
  };
}

export function publicPhoneLink(raw: unknown): string | undefined {
  if (typeof raw !== "string") return;
  const number = raw.trim();
  if (!/^\+?\d+(?:[ -]\d+)*$/.test(number)) return;
  const digits = number.replace(/[ -]/g, "");
  return /^\+?\d{7,15}$/.test(digits) ? `tel:${digits}` : undefined;
}
