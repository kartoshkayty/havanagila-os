const appIds = ['calculator', 'notes', 'paint', 'files', 'settings', 'about', 'trash', 'jump', 'dash', 'craft'] as const;

export type AppId = (typeof appIds)[number];

const knownAppIds = new Set<string>(appIds);

export function isAppId(value: string | undefined): value is AppId {
  return value !== undefined && knownAppIds.has(value);
}
