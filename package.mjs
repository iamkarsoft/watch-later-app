import { packager } from '@electron/packager'
const [dir] = await packager({
  dir: '.', name: 'Watch Later', out: 'dist', overwrite: true, platform: 'darwin', arch: process.arch, icon: 'assets/icon.icns', asar: true, prune: false,
  appBundleId: 'local.watchlater.app', appCategoryType: 'public.app-category.entertainment',
  protocols: [{ name: 'Watch Later link', schemes: ['watchlater'] }],
  // Everything is bundled into out/, so node_modules stays behind.
  ignore: (p) => !!p && !/^\/(out(\/|$)|package\.json$)/.test(p) || /\.map$|\.test\./.test(p),
  osxSign: { identity: '-', identityValidation: false, optionsForFile: () => ({ hardenedRuntime: false }) },
})
console.log(dir)
