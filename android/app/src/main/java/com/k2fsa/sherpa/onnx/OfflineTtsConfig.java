package com.k2fsa.sherpa.onnx;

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
