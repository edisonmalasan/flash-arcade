export interface FlashArcadeCapacitorConfig {
  appId: string;
  appName: string;
  webDir: string;
  android: {
    allowMixedContent: boolean;
    webContentsDebuggingEnabled: boolean;
    backgroundColor: string;
  };
  server: {
    androidScheme: "https" | "http";
    cleartext: boolean;
  };
}

const config: FlashArcadeCapacitorConfig = {
  appId: "org.flasharcade.app",
  appName: "Flash Arcade",
  webDir: "dist",
  android: {
    allowMixedContent: false,
    webContentsDebuggingEnabled: false,
    backgroundColor: "#101115",
  },
  server: {
    androidScheme: "https",
    cleartext: false,
  },
};

export default config;
