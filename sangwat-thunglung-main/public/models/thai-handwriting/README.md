# Thai handwriting model (runs in the browser)

Used by "บิลเขียนมือ" (handwritten bill photos). Loaded by `public/hw/handwriting-worker.mjs`
with ONNX Runtime Web (WebGPU when the device passes a self-check, otherwise WebAssembly).

- Source model: `HaZiHaZa/Thai_Handwriting_Recognition` on Hugging Face (TrOCR-style
  VisionEncoderDecoder: ViT-base encoder + 12-layer Electra-small decoder, 103M params).
  **The model card states no license — confirm the author's permission before relying on it commercially.**
- Converted with `torch.onnx.export` (opset 17): encoder `pixel_values[b,3,384,384] -> hidden[b,577,768]`,
  decoder `(input_ids[b,n], encoder_hidden_states) -> logits of the last token` (no KV cache, greedy decoding).
- Compressed: encoder 4-bit weight-only (MatMulNBits, block 32), decoder int8 dynamic.
  Accuracy on 60 held-out short handwritten lines: CER 0.045 for fp32, 0.045 in the browser after compression.
- Split into 20 MB parts (GitHub file limits, resumable caching). `model.json` lists the parts and SHA-256 sums;
  `vocab.json` holds the vocabulary, special token ids and a self-test reference.
