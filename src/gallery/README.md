# Patch gallery

Patches people sent in. Every `.json` file in this folder is listed under
**gallery** in the app's examples menu, sorted by title.

## Sending a patch

The easiest way: in Fractal Units, choose **examples… → send this patch to the
gallery…**. That opens a GitHub issue form with your patch link filled in; add
a title, your name and a few notes, and submit it.

Or send a pull request:

1. Give the patch a title and notes (they're shown in the sidebar), and **Save** it.
2. Add `"author": "Your name"` to its `meta`, next to `title` and `notes`.
3. Put the file here with a short lowercase name, e.g. `glass-rain.json`.
4. Open a pull request. Say that you made the patch and are happy for it to be
   published here.

## Adding a patch from an issue

1. Open the issue's link in the app; it loads the patch.
2. Set the title, notes and author: in the browser console,
   `app.patch.setMeta({ title, notes, author })` (dev server only), or edit the
   saved file.
3. **Save**, drop the `"samples"` field if there is one (gallery files must stay
   small), and move the file here.
4. Load it from the gallery on the dev server and measure each preset, as for
   the built-in examples (see CLAUDE.md).
