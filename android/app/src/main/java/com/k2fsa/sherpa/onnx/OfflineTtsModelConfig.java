package com.k2fsa.sherpa.onnx;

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
