// Ported from ethbak/icon-composer-mcp src/server.ts (MIT).
/**
 * The Apple .icon (Icon Composer, Liquid Glass) tools.
 * Same parameters, descriptions and behaviour as the source server's 12 tools;
 * only the names changed, to fit this server's icon_ prefix.
 */
import { z } from 'zod';
import { defineTool, rawResult, type Tool } from '../core/tool.js';
import { createIcon, addLayerToBundle, removeFromBundle, inspectBundle } from './lib/ops-bundle.js';
import { setGlassEffects, setAppearances, setFill, setLayerPosition, toggleFx } from './lib/ops-glass.js';
import { exportPreview, renderLiquidGlass, exportMarketing } from './lib/ops-render.js';

/** The source server's instructions, with the tool names as they are here. */
export const ICON_INSTRUCTIONS: string = `The icon_ tools create Apple .icon bundles with Liquid Glass effects for iOS 26+.

## Typical Workflow

1. **icon_create** — Start here. Provide a foreground image (PNG or SVG) and a background color. Returns a .icon bundle path.
2. **icon_add_layer** — Add additional layers (overlays, badges, backgrounds) to existing bundles.
3. **icon_set_fill** — Change background fill (solid color, gradient, automatic, or none).
4. **icon_set_glass_effects** — Configure Liquid Glass: specular highlights, blur material, shadows, translucency.
5. **icon_set_appearances** — Add dark mode or tinted mode overrides for the background fill or group properties.
6. **icon_export_preview** — Render a preview PNG. Uses Apple's ictool for Liquid Glass rendering when available, falls back to flat composite.
7. **icon_export_marketing** — Export a flat 1024x1024 PNG with no alpha channel for App Store Connect.

## Key Concepts

- A .icon bundle contains groups of layers. Each group has glass effects (specular, shadow, blur, translucency). Each layer has an image, scale, position, and opacity.
- **scale=1.0** is the standard glyph size (~65% of icon area in Apple's renderer). Use 0.5 for smaller, 1.5+ for larger.
- **Glass effects** only render visually when using ictool (macOS with Icon Composer.app installed). Flat previews show the composition without glass.
- Always call **icon_export_preview** after making changes so the user can see the result.
- For App Store submission, use **icon_export_marketing** to get an alpha-free PNG that won't be rejected (ITMS-90717).

## Tips

- SVG glyphs should use <path> elements, not <text> (Icon Composer warns on text elements).
- When the user asks to "create an icon", start with icon_create, show a preview, then iterate on glass effects and appearance.
- Use icon_read to inspect an existing bundle before modifying it.
- icon_set_layer_position adjusts glyph scale and offset within the icon.
- icon_toggle_fx quickly enables/disables all glass effects for comparison.
- **Inline images**: icon_export_preview, icon_render_liquid_glass, and icon_export_marketing return base64 images inline by default. If you are a terminal-based agent (e.g. Claude Code CLI) that cannot display images, pass \`return_image: false\` to avoid wasting tokens on base64 data you cannot render.`;


export const iconTools: Tool[] = [
  // Source tool: create_icon
  defineTool({
    name: 'icon_create',
    description:
      'Create an Apple Icon Composer .icon bundle from a foreground image and background color. Outputs a ready-to-use .icon bundle for Xcode 26.',
    effect: 'local',
    input: z.object({
      foreground_path: z.string().describe('Absolute path to foreground image (PNG or SVG)'),
      output_dir: z.string().describe('Directory to write the .icon bundle to'),
      bundle_name: z.string().default('AppIcon').describe('Name for the .icon bundle (without extension)'),
      bg_color: z.string().describe('Background color as hex (e.g. #0A66C2)'),
      dark_bg_color: z.optional(z.string()).describe('Dark mode background color as hex'),
      glyph_scale: z.number().min(0.1).max(3.0).default(1.75).describe('Scale of foreground glyph (0.1-2.0, default 1.0 fills ~65% of icon area in Icon Composer)'),
      specular: z.boolean().default(true).describe('Enable specular highlights (Liquid Glass)'),
      shadow_kind: z.enum(['neutral', 'layer-color', 'none']).default('layer-color').describe('Shadow type'),
      shadow_opacity: z.number().min(0).max(1).default(0.5).describe('Shadow opacity'),
      blur_material: z.optional(z.number().min(0).max(1)).describe('Liquid Glass blur amount (0-1, omit to disable)'),
      translucency_enabled: z.boolean().default(false).describe('Enable translucency gradient'),
      translucency_value: z.number().min(0).max(1).default(0.4).describe('Translucency amount (0-1)'),
      split_layers: z.boolean().default(true).describe('Split multi-shape SVGs into separate glass layers (each shape gets independent glass effects)'),
    }),
    handler: async (params) => rawResult(await createIcon(params)),
  }),
  // Source tool: add_layer_to_icon
  defineTool({
    name: 'icon_add_layer',
    description:
      'Add a new layer to an existing .icon bundle. Creates a new group or adds to an existing one.',
    effect: 'local',
    input: z.object({
      bundle_path: z.string().describe('Path to existing .icon bundle'),
      image_path: z.string().describe('Path to image file to add as layer'),
      layer_name: z.string().describe('Name for the layer'),
      group_index: z.number().default(0).describe('Group index to add to (0-based, default 0)'),
      create_group: z.boolean().default(false).describe('Create a new group for this layer'),
      opacity: z.number().min(0).max(1).default(1.0).describe('Layer opacity'),
      scale: z.number().min(0.1).max(2.0).default(1.0).describe('Layer scale'),
      offset_x: z.number().default(0).describe('X offset in points'),
      offset_y: z.number().default(0).describe('Y offset in points'),
      blend_mode: z.enum([
        'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
        'color-dodge', 'color-burn', 'soft-light', 'hard-light',
        'difference', 'exclusion', 'plus-darker', 'plus-lighter',
      ]).default('normal').describe('Blend mode'),
      glass: z.boolean().default(true).describe('Participate in Liquid Glass effects'),
    }),
    handler: async (params) => rawResult(await addLayerToBundle(params)),
  }),
  // Source tool: remove_layer
  defineTool({
    name: 'icon_remove_layer',
    description:
      'Remove a layer or entire group from an .icon bundle. Optionally cleans up orphaned asset files.',
    effect: 'local',
    input: z.object({
      bundle_path: z.string().describe('Path to .icon bundle'),
      target: z.enum(['layer', 'group']).describe('Whether to remove a single layer or an entire group'),
      group_index: z.number().describe('Group index (0-based)'),
      layer_index: z.optional(z.number()).describe('Layer index within the group (0-based, required when target=layer)'),
      cleanup_assets: z.boolean().default(true).describe('Delete orphaned asset files from the Assets directory'),
    }),
    handler: async (params) => rawResult(await removeFromBundle(params)),
  }),
  // Source tool: read_icon
  defineTool({
    name: 'icon_read',
    description:
      'Read and inspect an existing .icon bundle. Returns the manifest JSON and list of assets.',
    effect: 'read',
    input: z.object({
      bundle_path: z.string().describe('Path to .icon bundle'),
    }),
    handler: async (params) => rawResult(await inspectBundle(params)),
  }),
  // Source tool: set_fill
  defineTool({
    name: 'icon_set_fill',
    description:
      'Set the background fill of an .icon bundle. Supports solid colors and gradients.',
    effect: 'local',
    input: z.object({
      bundle_path: z.string().describe('Path to .icon bundle'),
      fill_type: z.enum(['solid', 'gradient', 'automatic', 'none']).describe('Fill type'),
      color: z.optional(z.string()).describe('Hex color for solid fill or gradient bottom'),
      color2: z.optional(z.string()).describe('Second hex color for gradient top'),
      gradient_angle: z.number().default(0).describe('Gradient angle in degrees (0 = bottom to top)'),
    }),
    handler: async (params) => rawResult(await setFill(params)),
  }),
  // Source tool: set_glass_effects
  defineTool({
    name: 'icon_set_glass_effects',
    description:
      'Configure Liquid Glass effects (specular, blur, shadow, translucency) on a layer group in an existing .icon bundle.',
    effect: 'local',
    input: z.object({
      bundle_path: z.string().describe('Path to .icon bundle'),
      group_index: z.number().default(0).describe('Group index to modify (0-based)'),
      specular: z.optional(z.boolean()).describe('Enable/disable specular highlights'),
      blur_material: z.optional(z.number().min(0).max(1).nullable()).describe('Blur amount (0-1, null to disable)'),
      shadow_kind: z.optional(z.enum(['neutral', 'layer-color', 'none'])).describe('Shadow type'),
      shadow_opacity: z.optional(z.number().min(0).max(1)).describe('Shadow opacity'),
      translucency_enabled: z.optional(z.boolean()).describe('Enable translucency'),
      translucency_value: z.optional(z.number().min(0).max(1)).describe('Translucency amount'),
      opacity: z.optional(z.number().min(0).max(1)).describe('Group opacity'),
      blend_mode: z.optional(z.enum([
        'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
        'color-dodge', 'color-burn', 'soft-light', 'hard-light',
        'difference', 'exclusion', 'plus-darker', 'plus-lighter',
      ])).describe('Blend mode'),
      lighting: z.optional(z.enum(['combined', 'individual'])).describe('Lighting mode'),
    }),
    handler: async (params) => rawResult(await setGlassEffects(params)),
  }),
  // Source tool: set_appearances
  defineTool({
    name: 'icon_set_appearances',
    description:
      'Set dark mode or tinted mode appearance overrides for the icon background fill, layer group, or individual layer properties.',
    effect: 'local',
    input: z.object({
      bundle_path: z.string().describe('Path to .icon bundle'),
      target: z.enum(['fill', 'group', 'layer']).describe('What to set appearance on'),
      group_index: z.number().default(0).describe('Group index (for target=group or target=layer)'),
      appearance: z.enum(['dark', 'tinted']).describe('Appearance mode'),
      layer_index: z.optional(z.number()).describe('Layer index within the group (required when target=layer)'),
      bg_color: z.optional(z.string()).describe('Background color hex for this appearance (target=fill)'),
      specular: z.optional(z.boolean()).describe('Specular for this appearance (target=group)'),
      shadow_kind: z.optional(z.enum(['neutral', 'layer-color', 'none'])).describe('Shadow kind (target=group)'),
      shadow_opacity: z.optional(z.number().min(0).max(1)).describe('Shadow opacity (target=group)'),
      opacity: z.optional(z.number().min(0).max(1)).describe('Opacity for this appearance (target=group or target=layer)'),
      blur_material: z.optional(z.number().min(0).max(1).nullable()).describe('Blur material for this appearance (target=group)'),
      translucency_enabled: z.optional(z.boolean()).describe('Enable translucency for this appearance (target=group)'),
      translucency_value: z.optional(z.number().min(0).max(1)).describe('Translucency amount for this appearance (target=group)'),
      hidden: z.optional(z.boolean()).describe('Hidden state for this appearance (target=group or target=layer)'),
      blend_mode: z.optional(z.enum([
        'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
        'color-dodge', 'color-burn', 'soft-light', 'hard-light',
        'difference', 'exclusion', 'plus-darker', 'plus-lighter',
      ])).describe('Blend mode for this appearance (target=layer)'),
      fill_color: z.optional(z.string()).describe('Fill color hex for this appearance (target=layer)'),
      position_scale: z.optional(z.number().min(0.05).max(3.0)).describe('Position scale for this appearance'),
      position_offset_x: z.optional(z.number()).describe('Position X offset for this appearance'),
      position_offset_y: z.optional(z.number()).describe('Position Y offset for this appearance'),
    }),
    handler: async (params) => rawResult(await setAppearances(params)),
  }),
  // Source tool: set_layer_position
  defineTool({
    name: 'icon_set_layer_position',
    description:
      'Set the scale (zoom) and offset of a layer or group within the .icon bundle. Use to zoom the glyph in/out or reposition it.',
    effect: 'local',
    input: z.object({
      bundle_path: z.string().describe('Path to .icon bundle'),
      target: z.enum(['layer', 'group']).default('layer').describe('Whether to set position on a layer or group'),
      group_index: z.number().default(0).describe('Group index (0-based)'),
      layer_index: z.optional(z.number()).describe('Layer index within the group (0-based, required for target=layer)'),
      scale: z.optional(z.number().min(0.05).max(3.0)).describe('Scale factor (0.05-3.0, where 1.0 = full size, 0.5 = half, 2.0 = double)'),
      offset_x: z.optional(z.number()).describe('X offset in points'),
      offset_y: z.optional(z.number()).describe('Y offset in points'),
    }),
    handler: async (params) => rawResult(await setLayerPosition(params)),
  }),
  // Source tool: toggle_fx
  defineTool({
    name: 'icon_toggle_fx',
    description:
      'Enable or disable all Liquid Glass effects (specular, shadow, blur, translucency) on every group in the .icon bundle at once.',
    effect: 'local',
    input: z.object({
      bundle_path: z.string().describe('Path to .icon bundle'),
      enabled: z.boolean().describe('true to enable all FX, false to disable'),
    }),
    handler: async (params) => rawResult(await toggleFx(params)),
  }),
  // Source tool: export_preview
  defineTool({
    name: 'icon_export_preview',
    description:
      'Render a preview of an .icon bundle. Uses Apple\'s ictool for Liquid Glass rendering by default (falls back to flat composite if Icon Composer is not installed). Supports canvas backgrounds and zoom.',
    effect: 'local',
    input: z.object({
      bundle_path: z.string().describe('Path to .icon bundle'),
      output_path: z.string().describe('Output path for the PNG file'),
      size: z.number().min(16).max(2048).default(1024).describe('Output size in pixels'),
      appearance: z.optional(z.enum(['dark', 'tinted'])).describe('Appearance mode to preview (omit for default/light)'),
      flat: z.boolean().default(false).describe('Force flat composite rendering (skip ictool/Liquid Glass)'),
      canvas_bg: z.optional(z.enum(['none', 'light', 'dark', 'checkerboard', 'homescreen-light', 'homescreen-dark'])).describe('Simple preset canvas background'),
      apple_preset: z.optional(z.enum(['sine-purple-orange', 'sine-gasflame', 'sine-magenta', 'sine-green-yellow', 'sine-purple-orange-black', 'sine-gray'])).describe('Apple Icon Composer preset background (overrides canvas_bg)'),
      canvas_bg_color: z.optional(z.string()).describe('Custom hex color for canvas background'),
      canvas_bg_image: z.optional(z.string()).describe('Path to custom background image'),
      zoom: z.number().min(0.1).max(3.0).default(1.0).describe('Zoom level — icon size relative to canvas (1.0 = full canvas, 0.5 = half size)'),
      return_image: z.boolean().default(true).describe('Return the rendered image inline as base64 (default true)'),
    }),
    handler: async (params) => rawResult(await exportPreview(params)),
  }),
  // Source tool: render_liquid_glass
  defineTool({
    name: 'icon_render_liquid_glass',
    description:
      'Render a pixel-perfect Liquid Glass preview using Apple\'s ictool. Produces the exact same rendering as iOS 26. Requires Icon Composer.app installed.',
    effect: 'local',
    input: z.object({
      bundle_path: z.string().describe('Path to .icon bundle'),
      output_path: z.string().describe('Output path for the PNG file'),
      platform: z.enum(['iOS', 'macOS', 'watchOS']).default('iOS').describe('Target platform'),
      rendition: z.enum(['Default', 'Dark', 'TintedLight', 'TintedDark', 'ClearLight', 'ClearDark']).default('Default').describe('Appearance rendition'),
      width: z.number().min(16).max(2048).default(1024).describe('Output width in pixels'),
      height: z.number().min(16).max(2048).default(1024).describe('Output height in pixels'),
      scale: z.number().min(1).max(3).default(1).describe('Scale factor (1x, 2x, 3x)'),
      light_angle: z.optional(z.number().min(0).max(360)).describe('Light angle in degrees (0-360). Controls direction of specular highlights and shadows.'),
      tint_color: z.optional(z.number().min(0).max(1)).describe('Tint hue (0-1) for tinted renditions'),
      tint_strength: z.optional(z.number().min(0).max(1)).describe('Tint strength (0-1) for tinted renditions'),
      canvas_bg: z.optional(z.enum(['none', 'light', 'dark', 'checkerboard', 'homescreen-light', 'homescreen-dark'])).describe('Simple preset canvas background'),
      apple_preset: z.optional(z.enum(['sine-purple-orange', 'sine-gasflame', 'sine-magenta', 'sine-green-yellow', 'sine-purple-orange-black', 'sine-gray'])).describe('Apple Icon Composer preset background (overrides canvas_bg)'),
      canvas_bg_color: z.optional(z.string()).describe('Custom hex color for canvas background'),
      canvas_bg_image: z.optional(z.string()).describe('Path to custom background image'),
      zoom: z.number().min(0.1).max(3.0).default(1.0).describe('Zoom level — icon size relative to canvas (1.0 = full canvas, 0.5 = half size)'),
      return_image: z.boolean().default(true).describe('Return the rendered image inline as base64 (default true)'),
    }),
    handler: async (params) => rawResult(await renderLiquidGlass(params)),
  }),
  // Source tool: export_marketing
  defineTool({
    name: 'icon_export_marketing',
    description:
      'Export a flat marketing PNG for App Store Connect. No Liquid Glass effects, no alpha channel. Produces a 1024x1024 (default) opaque PNG ready for upload.',
    effect: 'local',
    input: z.object({
      bundle_path: z.string().describe('Path to .icon bundle'),
      output_path: z.string().describe('Output path for the PNG file'),
      size: z.number().min(16).max(2048).default(1024).describe('Output size in pixels (default 1024)'),
      return_image: z.boolean().default(true).describe('Return the rendered image inline as base64 (default true)'),
    }),
    handler: async (params) => rawResult(await exportMarketing(params)),
  }),
];
