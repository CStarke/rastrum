import { defineConfig } from 'vite';

// GitHub Pages serves the site from /rastrum/ (the repository's name), not the
// root, so the built site (and `vite preview` of it) loads its scripts, fonts
// and samples from there. The dev server keeps serving from the root.
export default defineConfig(({ command, isPreview }) => ({
  base: command === 'build' || isPreview ? '/rastrum/' : '/',
}));
