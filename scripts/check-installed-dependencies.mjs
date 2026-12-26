#!/usr/bin/env node

const requiredModules = ['webgpu-utils', 'pngjs', '@playwright/test'];
const missingModules = requiredModules.filter((name) => {
  try {
    import.meta.resolve(name);
    return false;
  } catch {
    return true;
  }
});

if (missingModules.length > 0) {
  console.error(`[dependencies] Missing modules: ${missingModules.join(', ')}. Run "npm ci" to install the locked dependencies.`);
  process.exit(1);
}
