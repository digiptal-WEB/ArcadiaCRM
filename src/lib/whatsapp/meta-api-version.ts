/**
 * Graph API version used for every WhatsApp Cloud API call.
 *
 * Single source of truth so the send helpers and the template sync can't
 * drift apart. v25.0 is available until 2028-07-29; check the table before
 * bumping: https://developers.facebook.com/docs/graph-api/changelog
 */
export const META_API_VERSION = 'v25.0'
export const META_API_BASE = `https://graph.facebook.com/${META_API_VERSION}`
