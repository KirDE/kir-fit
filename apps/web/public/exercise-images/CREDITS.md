# Exercise image credits

The 96 local WebP images are manufacturer photographs, illustrations and video stills.
The manufacturers retain their respective copyrights. No open licence or
permission to redistribute these assets is claimed.

[SOURCES.json](SOURCES.json) records the product and image URLs or PDF location,
manufacturer, retrieval date, asset name, dimensions and SHA-256 digest of each
local file.

## Life Fitness Insignia

© Life Fitness. The 23 images were obtained from official Life Fitness product
pages on 2026-11-04 and resized and encoded as WebP. The equipment is unchanged.

The earlier review of the [legal page](https://www.lifefitness.com/en-us/legal)
and [terms](https://www.lifefitness.com/en-us/legal/terms-conditions) found no
affirmative redistribution licence or explicit image-reuse prohibition on those
pages. That review covered Life Fitness only.

## Technogym Selection 900

© Technogym. The 28 images were obtained from official Technogym product
sources on 2026-12-20. Each JPEG was verified against its supplied SHA-256
digest and converted to WebP at its original dimensions. The manifest includes
the model code and original JPEG digest in addition to the local file digest.

Hip Thrust is model MN2P. The manufacturer's image feed uses the path
`MNP2/selection-900-hip-thrust-MN2-plp.jpg` for that product. The manifest
preserves the original URL and the product page's model code.

## BodyCraft XPress

© BODYCRAFT. The 45 WebP images come from two supplied PDFs. For the 42
exercises illustrated in `XpressPoster.pdf`, each `region` gives the left and
top offsets, width and height in pixels on the 6000 × 9000 poster at 250 dpi.
Single Cable Curl uses the second photograph because the first is damaged.

Three stills come from `videos.pdf`. The manifest uses the exercise numbers
printed in the guide, which skips 32 and 38. Calf Raise (31) shows Standing
Calf Raise, Bowling (42) shows Bowling and Overhand Pitch (43) shows Baseball
Throw. The seated Leg Press Calf Raise is illustrated on the poster.

BodyCraft WebP dimensions are twice those of the source crops or stills on
each axis. The enlargement blends Real-ESRGAN general x4v3 detail with a
resampled original. The poster regions above remain in source coordinates.
