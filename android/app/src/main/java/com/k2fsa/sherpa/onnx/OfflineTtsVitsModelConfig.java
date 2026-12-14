// The offline-TTS engine of sherpa-onnx (v1.10.30, android/SherpaOnnxTts/.../Tts.kt), as Java
// (one public class per file): this project compiles Java only. The native names match
// libsherpa-onnx-jni, which registers its methods itself.
package com.k2fsa.sherpa.onnx;

public class OfflineTtsVitsModelConfig {
    public String model;
    public String lexicon;
    public String tokens;
    public String dataDir;
    public String dictDir;
    public float noiseScale;
    public float noiseScaleW;
    public float lengthScale;

    public OfflineTtsVitsModelConfig(String model, String lexicon, String tokens, String dataDir, String dictDir, float noiseScale, float noiseScaleW, float lengthScale) {
        this.model = model;
        this.lexicon = lexicon;
        this.tokens = tokens;
        this.dataDir = dataDir;
        this.dictDir = dictDir;
        this.noiseScale = noiseScale;
        this.noiseScaleW = noiseScaleW;
        this.lengthScale = lengthScale;
    }
}
