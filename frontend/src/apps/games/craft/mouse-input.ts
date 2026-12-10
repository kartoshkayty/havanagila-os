export interface CraftMouseProfile {
  readonly preferRawLock: boolean;
  readonly preciseDrag: boolean;
}

export function craftMouseProfile(userAgent: string): CraftMouseProfile {
  // Firefox on iOS uses WebKit, not Gecko. Leave it and Chromium on their
  // existing input paths. Firefox 152 shipped requestPointerLock's raw option.
  const firefox = /\bGecko\/\d+.*\bFirefox\/(\d+)/i.exec(userAgent);
  return {
    preferRawLock: !!firefox && Number(firefox[1]) >= 152,
    preciseDrag: firefox !== null,
  };
}
