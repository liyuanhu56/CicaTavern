// The offline-TTS engine of sherpa-onnx (v1.10.30, android/SherpaOnnxTts/.../Tts.kt), as Java:
// this project compiles Java only. The native names match libsherpa-onnx-jni, which registers
// its methods itself, so the usual JNI naming rules do not apply here.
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

public class OfflineTtsModelConfig {
    public OfflineTtsVitsModelConfig vits;
    public int numThreads;
    public boolean debug;
    public String provider;

    public OfflineTtsModelConfig(OfflineTtsVitsModelConfig vits, int numThreads, boolean debug, String provider) {
        this.vits = vits;
        this.numThreads = numThreads;
        this.debug = debug;
        this.provider = provider;
    }
}

public class OfflineTtsConfig {
    public OfflineTtsModelConfig model;
    public String ruleFsts;
    public String ruleFars;
    public int maxNumSentences;

    public OfflineTtsConfig(OfflineTtsModelConfig model, String ruleFsts, String ruleFars, int maxNumSentences) {
        this.model = model;
        this.ruleFsts = ruleFsts;
        this.ruleFars = ruleFars;
        this.maxNumSentences = maxNumSentences;
    }
}

class GeneratedAudio {
    final float[] samples;
    final int sampleRate;

    GeneratedAudio(float[] samples, int sampleRate) {
        this.samples = samples;
        this.sampleRate = sampleRate;
    }
}

public class OfflineTts {
    private long ptr;

    public OfflineTts(android.content.res.AssetManager assetManager, OfflineTtsConfig config) {
        ptr = assetManager != null ? newFromAsset(assetManager, config) : newFromFile(config);
    }

    public int sampleRate() { return getSampleRate(ptr); }
    public int numSpeakers() { return getNumSpeakers(ptr); }

    public GeneratedAudio generate(String text, int sid, float speed) {
        Object[] out = generateImpl(ptr, text, sid, speed);
        return new GeneratedAudio((float[]) out[0], (int) out[1]);
    }

    public GeneratedAudio generateWithCallback(String text, int sid, float speed, java.util.function.ToIntFunction<float[]> callback) {
        Object[] out = generateWithCallbackImpl(ptr, text, sid, speed, callback);
        return new GeneratedAudio((float[]) out[0], (int) out[1]);
    }

    public void allocate() {
        if (ptr == 0L) ptr = newFromFile(null);
    }

    public void free() {
        if (ptr != 0L) {
            delete(ptr);
            ptr = 0;
        }
    }

    public void release() { free(); }

    @Override
    protected void finalize() throws Throwable {
        if (ptr != 0L) {
            delete(ptr);
            ptr = 0;
        }
        super.finalize();
    }

    private native long newFromAsset(android.content.res.AssetManager assetManager, OfflineTtsConfig config);
    private native long newFromFile(OfflineTtsConfig config);
    private native void delete(long ptr);
    private native int getSampleRate(long ptr);
    private native int getNumSpeakers(long ptr);
    private native Object[] generateImpl(long ptr, String text, int sid, float speed);
    private native Object[] generateWithCallbackImpl(long ptr, String text, int sid, float speed, java.util.function.ToIntFunction<float[]> callback);

    static {
        System.loadLibrary("sherpa-onnx-jni");
    }
}
