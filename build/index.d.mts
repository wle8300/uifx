interface UIfxConfig {
    volume?: number;
    throttleMs?: number;
    interrupt?: boolean;
    onError?: (error: Error) => void;
}
declare class UIfx {
    readonly file: string;
    volume: number;
    readonly throttleMs: number;
    readonly interrupt: boolean;
    private readonly onError?;
    private lastPlayedAt;
    private activePlayback;
    private instanceGain;
    private playSequence;
    constructor(file: string, config?: UIfxConfig);
    play: (volume?: number) => this;
    setVolume: (volume: number) => this;
    private getInstanceGainNode;
    private startBuffer;
    private stopActivePlayback;
    private reportError;
}
type UIFx = UIfx;

export { UIfx, UIfx as default };
export type { UIFx, UIfxConfig };
