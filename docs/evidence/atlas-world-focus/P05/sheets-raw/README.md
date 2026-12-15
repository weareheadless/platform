# P05 raw material-sheet generation

Generated five raw images with OpenRouter chat completions using `openai/gpt-5.4-image-2`. Each request used one verbatim proposal prompt plus its target-size/aspect wording. No post-processing, resizing, tiling, or runtime wiring was performed. No call failed and no call was retried.

## Cost

| Sheet | Actual call cost |
|---|---:|
| sea-water-planes | $0.226706 |
| sky-cloud-density | $0.226738 |
| facade-modular | $0.226506 |
| roofscape-modular | $0.226928 |
| canopy-cutout | $0.225766 |
| **Five generated sheets** | **$1.132644** |

Prior probes (two calls) cost $0.224940 + $0.224986 = **$0.449926**. Total including probes: **$1.582570**. This exceeds the stated $1.25 ceiling by **$0.332570**; the overage is reported explicitly, not concealed. There were five generation calls and no further calls were made.

## Dimensions and files

All outputs were PNG. OpenRouter returned 1024×1024 for every image, including requested non-square/512 targets; files are reported as returned, without faking dimensions.

| File | Actual dimensions | Requested target | Match? | Bytes | SHA-256 |
|---|---:|---:|---|---:|---|
| `sea-water-planes.png` | 1024×1024 | 1024×1024 square | Yes | 2,026,915 | `20e5686e29a60249d57a966bdc25120a1aac3de73fe617ac81bce535b1e6d489` |
| `sky-cloud-density.png` | 1024×1024 | 2048×512, 4:1 | No; square, half target width | 1,168,391 | `7528baf419c463555d1cda291ef107de4bb89c0051c00bf417e3723a86997e77` |
| `facade-modular.png` | 1024×1024 | 1024×1024 square | Yes | 1,299,006 | `4f1ad91f7e964709d2d32f49988d24c333731a197120f64eee94160197427c5b` |
| `roofscape-modular.png` | 1024×1024 | 1024×1024 square | Yes | 1,629,806 | `874ed5d497b19a92a44079e60037bcc6f57d4bae48edd0d8f3e03cc2e37b5045` |
| `canopy-cutout.png` | 1024×1024 | 512×512 square | No; square, 2× target dimensions | 2,149,613 | `c56f0f2d55a9740d2ce0a0223ea799b589cb72d41cd24c04e727a0168c70d3c6` |

Per-call prompts, timestamps, elapsed times, usage token fields and costs are recorded in `ledger.json`. `image_tokens` was not present in the provider usage response and is `null`. The reproducible request script is `generate_sheets.py`; it reads the key from the configured OpenRouter auth file without printing it.
