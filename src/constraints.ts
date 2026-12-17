export const desiredCapConstraints = {
  platformName: { presence: true, isString: true },
  app: { isString: true },
  appName: { isString: true },
  appArguments: { isArray: true },
  launchTimeout: { isNumber: true },
  terminateOnDelete: { isBoolean: true },
  failureArtifacts: { isString: true },
  background: { isBoolean: true },
} as const;

export type Xa11yConstraints = typeof desiredCapConstraints;
