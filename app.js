const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

class PhysicsManager {
    constructor() {
        this.sourceData = null;
        this.targetFiles = []; // Array of { name, data }
        this.selectedSourceIndices = new Set();
        // 移植先の .cdi3.json を読んだときだけ入るパラメーター ID 集合（参照切れ検査用）
        this.targetParamIds = null;
        this.targetParamSource = '';
        this.undoSnapshot = null;

        this.initUI();
    }

    initUI() {
        // Modal
        this.modal = document.getElementById('modal-overlay');
        this.modalTitle = document.getElementById('modal-title');
        this.modalBody = document.getElementById('modal-body');
        this.modalClose = document.getElementById('modal-close');
        this.modalOk = document.getElementById('modal-ok');

        // File selectors
        this.sourceInput = document.getElementById('source-input');
        this.targetInput = document.getElementById('target-input');
        this.sourceDrop = document.getElementById('source-drop');
        this.targetDrop = document.getElementById('target-drop');

        // Lists and Search
        this.sourceList = document.getElementById('source-list');
        this.targetList = document.getElementById('target-list');
        this.sourceSearch = document.getElementById('source-search');
        this.targetSearch = document.getElementById('target-search');

        // Buttons
        this.transferBtn = document.getElementById('transfer-btn');
        this.downloadBtn = document.getElementById('download-btn');
        this.resetBtn = document.getElementById('reset-btn');
        this.undoBtn = document.getElementById('undo-btn');

        this.registerEvents();
    }

    registerEvents() {
        // Find the cards
        const sourceCard = document.querySelector('.source-card');
        const targetCard = document.querySelector('.target-card');

        // Click handlers for file upload zones (Only on the drop area placeholder)
        this.sourceDrop.addEventListener('click', (e) => {
            if (e.target !== this.sourceInput) {
                this.sourceInput.click();
            }
        });
        this.targetDrop.addEventListener('click', (e) => {
            if (e.target !== this.targetInput) {
                this.targetInput.click();
            }
        });

        // Change handlers for file inputs
        this.sourceInput.onchange = (e) => this.handleFileSelect(e, 'source');
        this.targetInput.onchange = (e) => this.handleFileSelect(e, 'target');

        // Search handlers
        this.sourceSearch.oninput = () => this.renderList('source');
        this.targetSearch.oninput = () => this.renderList('target');

        // Transfer button
        this.transferBtn.onclick = () => this.transferSelected();

        // Download button
        this.downloadBtn.onclick = () => this.downloadAllResults();

        // Reset button
        this.resetBtn.onclick = () => { if (confirm('読み込んだ内容を破棄してリセットしますか？')) location.reload(); };

        // Undo
        this.undoBtn.onclick = () => this.undoLastTransfer();

        // キーボードでもドロップ枠を開けるように
        [[this.sourceDrop, this.sourceInput], [this.targetDrop, this.targetInput]].forEach(([zone, input]) => {
            zone.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
            });
        });

        // Modal close
        this.modalOk.onclick = () => this.hideModal();
        this.modal.onclick = (e) => { if(e.target === this.modal) this.hideModal(); };

        // Drag and drop events (BIND TO CARDS NOW)
        [['dragenter', 'dragover', 'dragleave', 'drop']].forEach(eventNames => {
            eventNames.forEach(eventName => {
                sourceCard.addEventListener(eventName, (e) => this.handleDragEvents(e, sourceCard), false);
                targetCard.addEventListener(eventName, (e) => this.handleDragEvents(e, targetCard), false);
            });
        });

        sourceCard.addEventListener('drop', (e) => {
            this.handleDragEvents(e, sourceCard);
            this.handleFileDrop(e, 'source');
        }, false);
        
        targetCard.addEventListener('drop', (e) => {
            this.handleDragEvents(e, targetCard);
            this.handleFileDrop(e, 'target');
        }, false);
    }

    showModal(title, bodyHtml) {
        this.modalTitle.textContent = title;
        this.modalBody.innerHTML = bodyHtml;
        this.modal.classList.add('active');
    }

    hideModal() {
        this.modal.classList.remove('active');
    }

    handleDragEvents(e, element) {
        e.preventDefault();
        e.stopPropagation();
        if (e.type === 'dragenter' || e.type === 'dragover') {
            element.classList.add('dragover');
        } else {
            element.classList.remove('dragover');
        }
    }

    handleFileDrop(e, type) {
        const dt = e.dataTransfer;
        this.processFiles(dt.files, type);
    }

    handleFileSelect(e, type) {
        this.processFiles(e.target.files, type);
    }

    async processFiles(files, type) {
        if (type === 'source') {
            const file = files[0];
            if (file) await this.processSingleSource(file);
        } else {
            for (let file of files) {
                if (!file.name.endsWith('.json')) continue;
                try {
                    const text = await file.text();
                    const data = JSON.parse(text);
                    if (data.Meta && data.PhysicsSettings) {
                        // 同じ名前のファイルは差し替え、別のファイルは追加（分けてドロップしても消えない）
                        const existing = this.targetFiles.findIndex(t => t.name === file.name);
                        if (existing >= 0) this.targetFiles[existing] = { name: file.name, data: data };
                        else this.targetFiles.push({ name: file.name, data: data });
                    } else if (Array.isArray(data.Parameters)) {
                        // .cdi3.json — パラメーター一覧。移植先に ID があるか照合するのに使う
                        this.targetParamIds = new Set(data.Parameters.map(p => p.Id));
                        this.targetParamSource = file.name;
                    }
                } catch (err) { console.error("Error parsing target:", file.name); }
            }

            this.renderTargetList();
            this.updateButtonStates();
            this.updateTargetCount();
            // cdi3 を読み込んだ直後にも「参照不足」バッジを更新する
            if (this.sourceData) this.renderList('source');
        }
    }

    updateTargetCount() {
        const countEl = document.getElementById('target-count');
        const paramNote = this.targetParamIds
            ? ` ／ パラメータ一覧: ${this.targetParamSource} (${this.targetParamIds.size})`
            : '';
        if (this.targetFiles.length > 0) {
            countEl.textContent = `${this.targetFiles.length} 個のファイルをロードしました` + paramNote;
            this.updateMetadata('target', this.targetFiles);
        } else {
            countEl.textContent = 'ターゲット未選択' + paramNote;
            this.resetMetadata('target');
        }
    }

    async processSingleSource(file) {
        try {
            const text = await file.text();
            const data = JSON.parse(text);
            if (!data.Meta || !data.PhysicsSettings) {
                this.showModal("ファイルエラー", "無効な .physics3.json 形式です。");
                return;
            }
            this.sourceData = data;
            document.getElementById('source-filename').textContent = file.name;
            this.selectedSourceIndices.clear();
            this.updateMetadata('source', this.sourceData);
            this.renderList('source');
            this.updateButtonStates();
            
            const dropArea = document.getElementById(`source-drop`);
            dropArea.style.borderColor = 'var(--success-color)';
            dropArea.querySelector('p').textContent = 'ファイルが正常に読み込まれました！';
        } catch (err) {
            this.showModal("エラーが発生しました", "解析中にエラーが発生しました。");
        }
    }

    resetMetadata(type) {
        document.getElementById(`${type}-groups-count`).textContent = '0';
        document.getElementById(`${type}-inputs-count`).textContent = '0';
        document.getElementById(`${type}-outputs-count`).textContent = '0';
        document.getElementById(`${type}-vertices-count`).textContent = '0';
    }

    missingRefs(setting) {
        if (!this.targetParamIds) return [];
        const ids = [];
        ['Input', 'Output'].forEach(key => (setting[key] || []).forEach(item => {
            if (item.Source && item.Source.Target === 'Parameter' && item.Source.Id) ids.push(item.Source.Id);
        }));
        return Array.from(new Set(ids)).filter(id => !this.targetParamIds.has(id));
    }

    undoLastTransfer() {
        if (!this.undoSnapshot) return;
        this.targetFiles = this.undoSnapshot;
        this.undoSnapshot = null;
        this.undoBtn.disabled = true;
        this.renderTargetList();
        this.updateButtonStates();
        this.updateTargetCount();
    }

    updateMetadata(type, dataOrArray) {
        if (!dataOrArray) return;
        
        let count = 0, inC = 0, outC = 0, vC = 0;
        const dataList = Array.isArray(dataOrArray) ? dataOrArray.map(t => t.data) : [dataOrArray];

        dataList.forEach(data => {
            count += data.Meta.PhysicsDictionary ? data.Meta.PhysicsDictionary.length : 0;
            data.PhysicsSettings.forEach(s => {
                inC += s.Input.length;
                outC += s.Output.length;
                vC += s.Vertices.length;
            });
        });

        document.getElementById(`${type}-groups-count`).textContent = count;
        document.getElementById(`${type}-inputs-count`).textContent = inC;
        document.getElementById(`${type}-outputs-count`).textContent = outC;
        document.getElementById(`${type}-vertices-count`).textContent = vC - count;
    }

    renderList(type) {
        if (type === 'target') return; // Target list is handled separately now
        const data = this.sourceData;
        const listEl = document.getElementById(`source-list`);
        const searchVal = document.getElementById(`source-search`).value.toLowerCase();
        listEl.innerHTML = '';
        if (!data) return;

        data.Meta.PhysicsDictionary.forEach((item, index) => {
            if (item.Name.toLowerCase().includes(searchVal)) {
                const setting = data.PhysicsSettings[index];
                const itemEl = document.createElement('div');
                itemEl.className = `list-item ${this.selectedSourceIndices.has(index) ? 'selected' : ''}`;
                const miss = this.missingRefs(setting);
                const missHtml = miss.length
                    ? ` <span class="warn-badge" title="${esc(miss.join(', '))}">参照不足 ${miss.length}</span>` : '';
                itemEl.innerHTML = `
                    <div class="item-content">
                        <span class="item-name">${esc(item.Name)}</span>
                        <div class="item-meta">
                            IN: ${setting.Input.length} | OUT: ${setting.Output.length} | 振り子: ${setting.Vertices.length - 1}${missHtml}
                        </div>
                    </div>
                `;
                itemEl.onclick = () => {
                    if (this.selectedSourceIndices.has(index)) {
                        this.selectedSourceIndices.delete(index);
                        itemEl.classList.remove('selected');
                    } else {
                        this.selectedSourceIndices.add(index);
                        itemEl.classList.add('selected');
                    }
                    this.updateButtonStates();
                };
                listEl.appendChild(itemEl);
            }
        });
    }

    renderTargetList() {
        const listEl = document.getElementById('target-list');
        listEl.innerHTML = '';
        if (this.targetFiles.length === 0) {
            listEl.innerHTML = '<div class="list-item" style="justify-content: center; color: var(--text-secondary);">ターゲット（複数）未選択</div>';
            return;
        }

        this.targetFiles.forEach((tf, index) => {
            const itemEl = document.createElement('div');
            itemEl.className = 'list-item';
            itemEl.innerHTML = `
                <div class="item-content">
                    <span class="item-name">${esc(tf.name)}</span>
                    <div class="item-meta">G: ${tf.data.Meta.PhysicsSettingCount} | クリックで詳細</div>
                </div>
                <i data-lucide="info" style="width:16px; opacity:0.6"></i>
            `;
            
            // Clicking target item shows its physics groups in modal
            itemEl.onclick = () => {
                const groups = tf.data.Meta.PhysicsDictionary.map((g, gi) => {
                    const s = tf.data.PhysicsSettings[gi];
                    return `<div style="padding: 8px; border-bottom: 1px solid var(--border-color); font-size: 0.9em;">
                        <b>${esc(g.Name)}</b> (I: ${s.Input.length} | O: ${s.Output.length})
                    </div>`;
                }).join('');
                
                this.showModal(`${tf.name} の設定内容`, `
                    <div style="max-height: 400px; overflow-y: auto; background: rgba(0,0,0,0.2); border-radius: 8px; padding: 10px;">
                        ${groups || '<p style="text-align:center; color:var(--text-secondary);">設定がありません</p>'}
                    </div>
                `);
            };
            
            listEl.appendChild(itemEl);
        });
        lucide.createIcons();
    }

    updateButtonStates() {
        this.transferBtn.disabled = !(this.sourceData && this.targetFiles.length > 0 && this.selectedSourceIndices.size > 0);
        this.downloadBtn.disabled = this.targetFiles.length === 0;
        
        if (this.targetFiles.length > 0) {
            this.downloadBtn.innerHTML = `<i data-lucide="download"></i> ${this.targetFiles.length}個のファイルを書き出し`;
            if (typeof lucide !== 'undefined') lucide.createIcons();
        } else {
            this.downloadBtn.innerHTML = `<i data-lucide="download"></i> 物理設定を書き出し`;
            if (typeof lucide !== 'undefined') lucide.createIcons();
        }
    }

    async transferSelected() {
        if (!this.sourceData || this.targetFiles.length === 0) return;

        const indices = Array.from(this.selectedSourceIndices).sort((a,b) => a-b);
        let duplicatesFound = [];
        let missingRefsFound = [];
        let applied = 0;

        // 取り消し用のスナップショット（移植前に取る）
        const snapshot = this.targetFiles.map(t => ({ name: t.name, data: JSON.parse(JSON.stringify(t.data)) }));

        // Process each target file
        this.targetFiles.forEach(target => {
            const targetData = target.data;
            indices.forEach(idx => {
                const sourceGroup = this.sourceData.Meta.PhysicsDictionary[idx];
                const newName = `(移植用)${sourceGroup.Name}`;

                // --- NEW: Duplication Check ---
                if (targetData.Meta.PhysicsDictionary.some(item => item.Name === newName)) {
                    duplicatesFound.push(`${target.name} -> ${newName}`);
                    return; // Skip this one
                }

                const newItemMeta = JSON.parse(JSON.stringify(sourceGroup));
                newItemMeta.Name = newName;
                const newItemSettings = JSON.parse(JSON.stringify(this.sourceData.PhysicsSettings[idx]));

                // Id が欠番でもぶつからないように最大値+1
                const maxN = targetData.PhysicsSettings.reduce((m, s) => {
                    const n = parseInt(String(s.Id || '').replace(/[^0-9]/g, ''), 10);
                    return Number.isFinite(n) ? Math.max(m, n) : m;
                }, 0);
                const newId = `PhysicsSetting${maxN + 1}`;
                newItemMeta.Id = newId;
                newItemSettings.Id = newId;

                targetData.Meta.PhysicsDictionary.push(newItemMeta);
                targetData.PhysicsSettings.push(newItemSettings);
                applied++;

                const miss = this.missingRefs(newItemSettings);
                if (miss.length) missingRefsFound.push(`${newName}: ${miss.join(' / ')}`);
            });
            this.recalculateMetadata(targetData);
        });

        this.renderTargetList();
        this.updateButtonStates();
        this.updateTargetCount();

        if (applied > 0) {
            this.undoSnapshot = snapshot;
            this.undoBtn.disabled = false;
        }

        const missingHtml = missingRefsFound.length
            ? `<p class="warn-badge" style="display:block;margin-top:12px">移植先のパラメーター一覧に無い参照があります：</p>
               <div class="warn-list" style="margin-top:6px">${missingRefsFound.map(esc).join('<br>')}</div>`
            : '';

        if (duplicatesFound.length > 0) {
            const body = `
                <p>以下のグループは既に存在するため、移植をスキップしました：</p>
                <div class="warning-list" style="margin-top:10px;">${duplicatesFound.map(esc).join('<br>')}</div>
                ${missingHtml}
            `;
            this.showModal("重複エラー", body);
        } else {
            this.showModal("成功", `${this.targetFiles.length}個のファイルに各${indices.length}個のグループを移植しました。${missingHtml}`);
        }
    }

    recalculateMetadata(data) {
        let inC = 0, outC = 0, vC = 0;
        data.PhysicsSettings.forEach(s => {
            inC += s.Input.length;
            outC += s.Output.length;
            vC += s.Vertices.length;
        });
        data.Meta.PhysicsSettingCount = data.Meta.PhysicsDictionary.length;
        data.Meta.TotalInputCount = inC;
        data.Meta.TotalOutputCount = outC;
        data.Meta.VertexCount = vC;
    }

    async downloadAllResults() {
        if (this.targetFiles.length === 0) return;

        let blob, fileName;

        // If only one file, prepare JSON
        if (this.targetFiles.length === 1) {
            const tf = this.targetFiles[0];
            const dataStr = JSON.stringify(tf.data, null, 4);
            blob = new Blob([dataStr], { type: "application/json;charset=utf-8" });
            fileName = `merge_${tf.name}`;
        } else {
            // Multi-file: Create a ZIP
            if (typeof JSZip === 'undefined') {
                this.showModal("エラー", "JSZipライブラリが読み込まれていないため、ZIP圧縮ができません。");
                return;
            }
            const zip = new JSZip();
            this.targetFiles.forEach(tf => {
                zip.file(`merge_${tf.name}`, JSON.stringify(tf.data, null, 4));
            });
            blob = await zip.generateAsync({ type: "blob" });
            fileName = `merge_physics_${new Date().getTime()}.zip`;
        }

        // --- NEW: Check for Python App Bridge ---
        if (window.pywebview && window.pywebview.api) {
            const reader = new FileReader();
            reader.onload = async () => {
                const b64 = reader.result.split(',')[1];
                const success = await window.pywebview.api.save_file(fileName, b64);
                if (!success) {
                    console.error("Native save failed or cancelled.");
                }
            };
            reader.readAsDataURL(blob);
            return;
        }

        // --- Regular Web Download Fallback ---
        const hasFileSaver = typeof saveAs !== 'undefined';
        if (hasFileSaver) {
            saveAs(blob, fileName);
        } else {
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.setAttribute('href', url);
            link.setAttribute('download', fileName);
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 100);
        }
    }
}

window.onload = () => { new PhysicsManager(); };
