# Fire crackle

`fire-crackle.mp3` is the original user-provided upload `soundreality-fire-crackling-sound-499636.mp3` (79.536 seconds, stereo, 48 kHz). No re-encoding was applied.

The Web Audio mixer loads it on demand and plays one shared loop. Its gain is capped at 0.08 before master volume, multiplied by the shared linear screen-distance falloff and apparent-fire-size factors, with stereo panning, with smoothed changes. Smoke alone makes no crackling sound. Pausing, menus, mute, and hidden tabs silence the ambience.

# Tech tree and fluorescent fixtures

- `tech-tree-power-on-1.m4a`, `tech-tree-power-on-2.m4a`, and `tech-tree-power-on-3.m4a` are the supplied `Switch_then_flicker` edits. The tree samples the playing clip's decoded amplitude for its brightness, and keeps that same audio clock across tabs.
- `tech-tree-power-off.m4a` is the supplied `Click_off.m4a`. It plays when the overlay closes.
- `fluorescent-flicker-loop.mp3` is the supplied `freesound_community-flickeringlight-90411.mp3`. The mixer crossfades the seam when it decodes the file. A shared stereo mix follows nearby working fluorescent panels in the Research Lab when the camera zooms in.

These copies retain the uploaded audio encoding.
