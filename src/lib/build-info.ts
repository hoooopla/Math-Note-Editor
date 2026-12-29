declare const __APP_VERSION__: string;
declare const __BUILD_COMMIT__: string;
declare const __BUILD_TIME__: string;

// Playwright also imports shared modules directly in Node, outside Vite.
export const buildInfo = {
    version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'unknown',
    commit: typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : '',
    builtAt: typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : ''
};
