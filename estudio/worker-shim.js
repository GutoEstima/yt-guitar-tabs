// TensorFlow.js 3 reads a few browser globals through `window`; workers only have `self`.
if (typeof window === 'undefined') globalThis.window = globalThis;
