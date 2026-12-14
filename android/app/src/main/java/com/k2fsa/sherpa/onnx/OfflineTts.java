package com.k2fsa.sherpa.onnx;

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
