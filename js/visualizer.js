/* ==========================================================================
   WEB AUDIO API CANVAS VISUALIZER (NEON TV STAGE ENGINE)
   ========================================================================== */

class MTVVisualizer {
    constructor(canvasId, corsAudioElement) {
        this.canvas = document.getElementById(canvasId);
        this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
        this.audio = corsAudioElement;

        this.audioCtx = null;
        this.analyser = null;
        this.source = null;
        this.dataArray = new Uint8Array(128);
        this.bufferLength = 128;
        this.isInitialized = false;
        this.useLiveAnalyser = false;

        this.currentMode = 'bars';
        this.animationId = null;
        this.particles = [];
        this.width = 800;
        this.height = 450;

        this.initCanvasSize();
        this.initParticles();

        if (this.canvas && typeof ResizeObserver !== 'undefined') {
            this.resizeObserver = new ResizeObserver(() => this.initCanvasSize());
            this.resizeObserver.observe(this.canvas.parentElement || this.canvas);
        } else {
            window.addEventListener('resize', () => this.initCanvasSize());
        }
    }

    initCanvasSize() {
        if (!this.canvas || !this.ctx) return;
        const target = this.canvas.parentElement || this.canvas;
        const rect = target.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        this.width = rect.width;
        this.height = rect.height;
        this.canvas.width = Math.floor(rect.width * dpr);
        this.canvas.height = Math.floor(rect.height * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    setupAudioContext() {
        if (this.isInitialized || !this.audio) return;

        try {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            if (!AudioContext) return;

            this.audioCtx = new AudioContext();
            this.analyser = this.audioCtx.createAnalyser();
            this.analyser.fftSize = 256;
            this.analyser.smoothingTimeConstant = 0.8;

            this.source = this.audioCtx.createMediaElementSource(this.audio);
            this.source.connect(this.analyser);
            this.analyser.connect(this.audioCtx.destination);

            this.bufferLength = this.analyser.frequencyBinCount;
            this.dataArray = new Uint8Array(this.bufferLength);
            this.isInitialized = true;
        } catch (e) {
            console.warn('AudioContext setup diferido o restringido:', e);
        }
    }

    setLiveAnalyserActive(isActive) {
        this.useLiveAnalyser = Boolean(isActive);
        if (this.useLiveAnalyser && !this.isInitialized) {
            this.setupAudioContext();
        }
    }

    setMode(mode) {
        this.currentMode = mode;
    }

    start() {
        if (this.useLiveAnalyser && this.audioCtx && this.audioCtx.state === 'suspended') {
            this.audioCtx.resume().catch(() => {});
        }
        this.initCanvasSize();
        if (!this.animationId) {
            this.render();
        }
    }

    stop() {
        if (this.animationId) {
            cancelAnimationFrame(this.animationId);
            this.animationId = null;
        }
    }

    initParticles() {
        this.particles = [];
        const palette = ['#FF0055', '#00F0FF', '#FFD700', '#39FF14'];
        for (let i = 0; i < 65; i++) {
            this.particles.push({
                x: Math.random() * 800,
                y: Math.random() * 450,
                radius: Math.random() * 3.5 + 1.5,
                vx: (Math.random() - 0.5) * 2.2,
                vy: (Math.random() - 0.5) * 2.2,
                color: palette[i % palette.length]
            });
        }
    }

    render() {
        this.animationId = requestAnimationFrame(() => this.render());
        if (!this.ctx) return;

        const width = this.width;
        const height = this.height;
        if (width <= 0 || height <= 0) return;

        const bgGrad = this.ctx.createLinearGradient(0, 0, 0, height);
        bgGrad.addColorStop(0, '#050508');
        bgGrad.addColorStop(1, '#12101a');
        this.ctx.fillStyle = bgGrad;
        this.ctx.fillRect(0, 0, width, height);

        let hasSignal = false;
        if (this.useLiveAnalyser && this.analyser && this.isInitialized) {
            this.analyser.getByteFrequencyData(this.dataArray);
            for (let i = 0; i < 16; i++) {
                if (this.dataArray[i] > 0) {
                    hasSignal = true;
                    break;
                }
            }
        }

        if (!hasSignal) {
            const t = Date.now() * 0.004;
            for (let i = 0; i < this.bufferLength; i++) {
                const bassPulse = i < 16 ? Math.abs(Math.sin(t * 1.4)) * 90 : 0;
                const wave = Math.sin(t * 1.8 + i * 0.22) * 45 + Math.cos(t * 0.9 - i * 0.14) * 25 + 90 + bassPulse;
                this.dataArray[i] = Math.max(12, Math.min(245, wave));
            }
        }

        switch (this.currentMode) {
            case 'wave':
                this.drawWave(width, height);
                break;
            case 'particles':
                this.drawParticles(width, height);
                break;
            case 'pulse':
                this.drawPulse(width, height);
                break;
            case 'bars':
            default:
                this.drawBars(width, height);
                break;
        }
    }

    drawBars(width, height) {
        const usableBins = Math.min(this.bufferLength, 64);
        const step = width / usableBins;
        const barWidth = Math.max(3, step - 3);

        for (let i = 0; i < usableBins; i++) {
            const val = this.dataArray[i] || 0;
            const barHeight = Math.max(6, (val / 255) * (height * 0.72));
            const x = i * step + 1.5;

            const grad = this.ctx.createLinearGradient(0, height - barHeight, 0, height);
            grad.addColorStop(0, '#00F0FF');
            grad.addColorStop(0.55, '#FF0055');
            grad.addColorStop(1, '#39FF14');

            this.ctx.fillStyle = grad;
            this.ctx.fillRect(x, height - barHeight, barWidth, barHeight);

            this.ctx.fillStyle = '#FFD700';
            this.ctx.fillRect(x, height - barHeight - 4, barWidth, 3);
        }
    }

    drawWave(width, height) {
        this.ctx.lineWidth = 3;
        this.ctx.strokeStyle = '#00F0FF';
        this.ctx.shadowBlur = 14;
        this.ctx.shadowColor = '#00F0FF';
        this.ctx.beginPath();

        const sliceWidth = width / this.bufferLength;
        let x = 0;

        for (let i = 0; i < this.bufferLength; i++) {
            const v = this.dataArray[i] / 128.0;
            const y = (v * height) / 3 + height / 3;

            if (i === 0) this.ctx.moveTo(x, y);
            else this.ctx.lineTo(x, y);
            x += sliceWidth;
        }

        this.ctx.lineTo(width, height / 2);
        this.ctx.stroke();
        this.ctx.shadowBlur = 0;
    }

    drawParticles(width, height) {
        const avgFreq = this.dataArray.reduce((a, b) => a + b, 0) / this.bufferLength;

        this.particles.forEach((p) => {
            p.x += p.vx * (1 + avgFreq * 0.018);
            p.y += p.vy * (1 + avgFreq * 0.018);

            if (p.x < 0) p.x = width;
            if (p.x > width) p.x = 0;
            if (p.y < 0) p.y = height;
            if (p.y > height) p.y = 0;

            const radius = p.radius + (avgFreq / 255) * 7;

            this.ctx.beginPath();
            this.ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
            this.ctx.fillStyle = p.color;
            this.ctx.shadowBlur = 10;
            this.ctx.shadowColor = p.color;
            this.ctx.fill();
            this.ctx.shadowBlur = 0;
        });
    }

    drawPulse(width, height) {
        const centerX = width / 2;
        const centerY = height / 2;
        const avgFreq = this.dataArray.reduce((a, b) => a + b, 0) / this.bufferLength;
        const baseRadius = Math.min(width, height) * 0.16 + (avgFreq / 255) * 35;

        for (let r = 3; r >= 1; r--) {
            this.ctx.beginPath();
            this.ctx.arc(centerX, centerY, baseRadius * (r * 0.35 + 0.65), 0, Math.PI * 2);
            this.ctx.strokeStyle = r === 1 ? '#FF0055' : r === 2 ? '#FFD700' : '#00F0FF';
            this.ctx.lineWidth = r * 2;
            this.ctx.shadowBlur = 18;
            this.ctx.shadowColor = this.ctx.strokeStyle;
            this.ctx.stroke();
            this.ctx.shadowBlur = 0;
        }

        const numRays = 36;
        for (let i = 0; i < numRays; i++) {
            const angle = (i * Math.PI * 2) / numRays;
            const freqVal = this.dataArray[i % this.bufferLength] || 50;
            const rayLen = (freqVal / 255) * 90;

            const x1 = centerX + Math.cos(angle) * baseRadius;
            const y1 = centerY + Math.sin(angle) * baseRadius;
            const x2 = centerX + Math.cos(angle) * (baseRadius + rayLen);
            const y2 = centerY + Math.sin(angle) * (baseRadius + rayLen);

            this.ctx.beginPath();
            this.ctx.moveTo(x1, y1);
            this.ctx.lineTo(x2, y2);
            this.ctx.strokeStyle = '#39FF14';
            this.ctx.lineWidth = 3;
            this.ctx.stroke();
        }
    }
}
