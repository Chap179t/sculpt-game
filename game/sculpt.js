/**
 * Sculpt Studio — Blender 雕刻學習遊戲
 * 用 Three.js 實現即時 3D 雕刻，支援整形/平滑/切割/抓取/壓平筆刷
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// ─── 全域狀態 ───
const state = {
  tool: 'inflate',       // inflate | smooth | crease | grab | flatten
  radius: 0.6,
  strength: 0.05,
  mirror: { x: true, y: false, z: false },  // Blender-style axis mirror
  isSculpting: false,
  strokeCount: 0,
  undoStack: [],          // 頂點位置快照
  redoStack: [],          // redo 棧
  maxUndo: 30,
  brushHits: [],          // 当前笔刷影响的顶点索引
  brushWeights: [],       // 每个顶点的权重
  wireframeVisible: true,
  brushVisible: true,
  autoStroke: false,      // Shift+D 自動雕刻
  lastStrength: 0.08,     // Shift+Shift 反向筆刷用
  currentModel: 'sphere',
  strokeInvert: false,    // Ctrl+左鍵 = 反轉筆刷效果
  strokeLinear: false,    // Shift+左鍵 = 直線筆刷
  strokeStart: null,      // 直線筆刷起點
  strokeDistance: 0,      // 本次筆觸累計拖曳距離
  strokeDecay: 1.0,       // 筆觸衰減係數（隨距離降低）
};

// ─── Three.js 場景 ───
let scene, camera, renderer, controls;
let mesh, originalPositions, normals;
let raycaster, mouse, intersectPoint;
let brushIndicator;  // 筆刷範圍指示器
let gridHelper;

const canvas = document.getElementById('sculpt-canvas');
const clock = new THREE.Clock();

// ─── 初始化 ───
function init() {
  try {
  // 場景
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1a1a2e);
  scene.fog = new THREE.Fog(0x1a1a2e, 15, 30);

  // 相機
  camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 100);
  camera.position.set(3, 2.5, 4);

  // 渲染器
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;

  // 控制器
  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 1.5;
  controls.maxDistance = 15;
  controls.target.set(0, 0.5, 0);
  // Shift+drag 旋轉，一般拖曳雕刻
  // Blender 雕刻模式滑鼠配置：
  // 中鍵拖曳 = Orbit（環繞旋轉），Shift+中鍵 = Pan（平移），Ctrl+中鍵 = Zoom（縮放）
  // 右鍵拖曳 = 也旋轉（Blender 預設是中鍵，但右鍵旋轉是常見慣例）
  controls.mouseButtons = {
    LEFT: null,  // 左鍵給雕刻用
    MIDDLE: THREE.MOUSE.ROTATE,
    RIGHT: THREE.MOUSE.ROTATE,
  };
  controls.touches = {
    ONE: null,
    TWO: THREE.TOUCH.DOLLY_ROTATE,
  };
  // 自訂：Shift+中鍵 = Pan, Ctrl+中鍵 = Zoom
  controls.enablePan = true;
  controls.panSpeed = 1.0;
  controls.rotateSpeed = 1.0;
  controls.zoomSpeed = 1.0;

  // 燈光
  const ambientLight = new THREE.AmbientLight(0x404060, 0.6);
  scene.add(ambientLight);

  const mainLight = new THREE.DirectionalLight(0xffeedd, 1.8);
  mainLight.position.set(5, 8, 5);
  mainLight.castShadow = true;
  mainLight.shadow.mapSize.set(2048, 2048);
  mainLight.shadow.camera.near = 0.5;
  mainLight.shadow.camera.far = 25;
  mainLight.shadow.camera.left = -5;
  mainLight.shadow.camera.right = 5;
  mainLight.shadow.camera.top = 5;
  mainLight.shadow.camera.bottom = -5;
  scene.add(mainLight);

  const fillLight = new THREE.DirectionalLight(0x8888ff, 0.4);
  fillLight.position.set(-3, 2, -3);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0xff8844, 0.3);
  rimLight.position.set(0, -2, -5);
  scene.add(rimLight);

  // 地面網格
  gridHelper = new THREE.GridHelper(10, 20, 0x333355, 0x222244);
  gridHelper.position.y = -0.01;
  scene.add(gridHelper);

  // 地面平面（接收陰影）
  const groundGeo = new THREE.PlaneGeometry(20, 20);
  const groundMat = new THREE.ShadowMaterial({ opacity: 0.3 });
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // 雕刻網格 — 高細分球體
  createSculptMesh();

  // 筆刷指示器
  createBrushIndicator();

  // 參考圖 3D 預覽
  initRefRenderer();
  updateRefMesh();

  // Raycaster
  raycaster = new THREE.Raycaster();
  mouse = new THREE.Vector2();
  intersectPoint = new THREE.Vector3();

  // 事件
  setupEvents();

  // 更新統計
  updateStats();
  updateRefPanel('sphere');
  updateTutorialUI();

  // 除錯鉤子（讓外部可以檢查幾何狀態）
  window.__SCULPT_DEBUG__ = {
    getMesh: () => mesh,
    getScene: () => scene,
    getCamera: () => camera,
    getState: () => state,
    inspectGeometry: () => {
      const pos = mesh.geometry.attributes.position;
      const arr = pos.array;
      let minR = Infinity, maxR = 0, nanCount = 0;
      let degenerateFaces = 0;
      const index = mesh.geometry.index;
      
      for (let i = 0; i < arr.length; i += 3) {
        const x = arr[i], y = arr[i+1], z = arr[i+2];
        if (isNaN(x) || isNaN(y) || isNaN(z)) { nanCount++; continue; }
        const r = Math.sqrt(x*x + y*y + z*z);
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
      }
      
      if (index) {
        const idx = index.array;
        for (let i = 0; i < idx.length; i += 3) {
          const a = idx[i]*3, b = idx[i+1]*3, c = idx[i+2]*3;
          const dx1 = arr[a]-arr[b], dy1 = arr[a+1]-arr[b+1], dz1 = arr[a+2]-arr[b+2];
          const dx2 = arr[b]-arr[c], dy2 = arr[b+1]-arr[c+1], dz2 = arr[b+2]-arr[c+2];
          const dx3 = arr[c]-arr[a], dy3 = arr[c+1]-arr[a+1], dz3 = arr[c+2]-arr[a+2];
          const e1 = dx1*dx1+dy1*dy1+dz1*dz1;
          const e2 = dx2*dx2+dy2*dy2+dz2*dz2;
          const e3 = dx3*dx3+dy3*dy3+dz3*dz3;
          const minE = Math.min(e1, e2, e3);
          if (minE < 0.00001) degenerateFaces++;
        }
      }
      
      return {
        vertexCount: pos.count,
        minRadius: minR.toFixed(3),
        maxRadius: maxR.toFixed(3),
        nanVertices: nanCount,
        degenerateFaces,
        totalFaces: index ? index.count / 3 : 0,
        strokeDecay: state.strokeDecay,
        strokeDistance: state.strokeDistance,
        mirror: state.mirror,
      };
    },
  };

  // 開始渲染
  animate();
  } catch(e) {
    console.error('INIT ERROR:', e.message, e.stack);
    window.__INIT_ERROR__ = e.message + '\n' + e.stack;
  }
}

// ─── 幾何工具：把 non-indexed 幾何轉成共享拓扑的 indexed 幾何 ───
// Three.js 的 IcosahedronGeometry 是 non-indexed（每三角形獨立頂點），
// 這會讓平滑筆刷的邻居查詢失效、頂點各自飛散。合并重複頂點後拓扑才共享。
function toIndexed(geo) {
  if (geo.index) return geo;  // 已經 indexed
  
  const pos = geo.attributes.position;
  const arr = pos.array;
  const vertexMap = new Map();   // 量化位置 → 新頂點索引
  const newPos = [];
  const newIdx = [];
  const precision = 1e5;         // 位置量化精度
  
  const keyOf = (x, y, z) => 
    `${Math.round(x * precision)},${Math.round(y * precision)},${Math.round(z * precision)}`;
  
  for (let i = 0; i < pos.count; i++) {
    const x = arr[i*3], y = arr[i*3+1], z = arr[i*3+2];
    const key = keyOf(x, y, z);
    let idx = vertexMap.get(key);
    if (idx === undefined) {
      idx = newPos.length / 3;
      vertexMap.set(key, idx);
      newPos.push(x, y, z);
    }
    newIdx.push(idx);
  }
  
  const indexed = new THREE.BufferGeometry();
  indexed.setAttribute('position', new THREE.Float32BufferAttribute(newPos, 3));
  indexed.setIndex(newIdx);
  indexed.computeVertexNormals();
  return indexed;
}

// ─── 模型定義 ───
const MODEL_DEFS = {
  sphere: {
    name: '球體', icon: '⬤',
    ref: {
      desc: '基礎雕刻練習。對稱雕出五官、肌肉起伏。',
      tips: ['用整形筆刷堆出基本形體', '平滑筆刷柔化過渡面', '切割筆刷刻出輪廓線'],
      parts: '顱骨輪廓 · 眉弓 · 顴骨 · 下頷線',
    },
    finished(pos) {
      // 完成的頭部形态：眉弓、鼻樑、下巴、顴骨
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const r = Math.sqrt(x*x + y*y + z*z);
        if (r < 0.01) continue;
        // 眉弓突出（前額下方兩側）
        if (z > 0.5 && y > 0.15 && y < 0.45 && Math.abs(x) > 0.15 && Math.abs(x) < 0.55) {
          const bulge = 0.12 * Math.cos((y - 0.3) / 0.15 * Math.PI / 2) * (1 - Math.abs(x) / 0.55);
          z += bulge;
        }
        // 鼻樑（中央突出）
        if (z > 0.6 && Math.abs(x) < 0.18 && y > -0.15 && y < 0.35) {
          const nose = 0.18 * (1 - Math.abs(x) / 0.18) * (1 - Math.abs(y - 0.1) / 0.25);
          z += Math.max(0, nose);
        }
        // 下巴（下方中央突出）
        if (z > 0.3 && Math.abs(x) < 0.3 && y < -0.5) {
          const chin = 0.15 * (1 - Math.abs(x) / 0.3) * ((-y - 0.5) / 0.5);
          z += chin;
        }
        // 顴骨（兩側突出）
        if (Math.abs(x) > 0.5 && y > -0.1 && y < 0.3 && z > 0.2) {
          const cheek = 0.1 * ((Math.abs(x) - 0.5) / 0.5) * (1 - Math.abs(y - 0.1) / 0.2);
          x += Math.sign(x) * cheek;
          z += cheek * 0.5;
        }
        // 眼窝凹陷
        if (z > 0.55 && Math.abs(x) > 0.2 && Math.abs(x) < 0.5 && y > 0.25 && y < 0.5) {
          const socket = -0.06 * (1 - Math.abs(y - 0.375) / 0.125);
          z += socket;
        }
        pos.setXYZ(i, x, y, z);
      }
    },
    build() {
      const geo = toIndexed(new THREE.IcosahedronGeometry(1.2, 9)); // 6000 頂點，共享拓扑
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        if (y < -0.5) {
          const factor = 1 + (y + 0.5) * 0.3;
          pos.setX(i, pos.getX(i) * factor);
          pos.setZ(i, pos.getZ(i) * factor);
        }
        if (y > 0.8) pos.setY(i, y * 1.15);
      }
      geo.computeVertexNormals();
      return { geo, posY: 1.2 };
    }
  },
  head: {
    name: '頭部', icon: '🗣',
    ref: {
      desc: '人像雕刻起手式。注意三庭五眼比例。',
      tips: ['額頭→眉→鼻→下巴 = 三庭等分', '臉寬 = 五隻眼睛寬度', '眉弓和顴骨是男女性別關鍵'],
      parts: '額骨 · 眉弓 · 顴骨 · 鼻樑 · 下頷角 · 下巴',
    },
    finished(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        // 眉弓突出
        if (z > 0.3 && y > 0.05 && y < 0.45 && Math.abs(x) > 0.08 && Math.abs(x) < 0.55) {
          const brow = 0.2 * Math.cos((y - 0.25) / 0.2 * Math.PI / 2) * (1 - Math.abs(x) / 0.55);
          z += brow;
        }
        // 鼻樑 + 鼻尖（大幅突出）
        if (z > 0.4 && Math.abs(x) < 0.25 && y > -0.25 && y < 0.35) {
          const nose = 0.35 * (1 - Math.abs(y - 0.05) / 0.3) * (1 - Math.abs(x) / 0.25);
          z += Math.max(0, nose);
        }
        // 嘴部凹陷
        if (z > 0.4 && Math.abs(x) < 0.4 && y > -0.5 && y < -0.15) {
          z -= 0.08 * (1 - Math.abs(y + 0.32) / 0.18);
        }
        // 下巴突出
        if (z > 0.2 && Math.abs(x) < 0.4 && y < -0.5) {
          z += 0.22 * (1 - Math.abs(x) / 0.4) * ((-y - 0.5) / 0.45);
        }
        // 顴骨外扩
        if (Math.abs(x) > 0.4 && y > -0.2 && y < 0.3 && z > 0.1) {
          const c = 0.15 * ((Math.abs(x) - 0.4) / 0.45);
          x += Math.sign(x) * c;
        }
        // 下頷角
        if (Math.abs(x) > 0.5 && y > -0.65 && y < -0.3 && z > -0.3) {
          x += Math.sign(x) * 0.1;
        }
        // 眼窝凹陷
        if (z > 0.4 && Math.abs(x) > 0.12 && Math.abs(x) < 0.45 && y > 0.15 && y < 0.45) {
          z -= 0.1;
        }
        // 太陽穴微凹
        if (Math.abs(x) > 0.6 && y > 0.3 && y < 0.6 && z > 0) {
          x -= Math.sign(x) * 0.05;
        }
        pos.setXYZ(i, x, y, z);
      }
    },
    build() {
      const geo = toIndexed(new THREE.IcosahedronGeometry(1.0, 9));
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const yNorm = y / 1.0;
        const widthFactor = 1 - 0.15 * yNorm * yNorm;
        x *= widthFactor;
        z *= widthFactor;
        if (y < -0.3) {
          const chinFactor = 1 + (y + 0.3) * 0.4;
          x *= chinFactor;
          z *= chinFactor * 0.85;
        }
        if (z < -0.5) z *= 1.1;
        if (z > 0.6 && y > 0.2) z *= 1.08;
        pos.setXYZ(i, x, y, z);
      }
      geo.computeVertexNormals();
      return { geo, posY: 1.3 };
    }
  },
  torso: {
    name: '軀幹', icon: '🫁',
    ref: {
      desc: '身體核心形體。注意胸腰臀比例曲線。',
      tips: ['肩膀寬度 ≈ 頭寬 × 2', '腰線在肚臍上方', '男性倒三角、女性沙漏型'],
      parts: '鎖骨 · 胸大肌 · 腹直肌 · 腰方肌 · 臀肌',
    },
    finished(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const yN = (y + 1) / 2;
        // 胸大肌（前側兩塊）
        if (z > 0.3 && yN > 0.55 && yN < 0.8 && Math.abs(x) > 0.1) {
          z += 0.12 * Math.sin((yN - 0.55) / 0.25 * Math.PI);
        }
        // 腹直肌（六塊肌凹陷）
        if (z > 0.35 && yN > 0.25 && yN < 0.55 && Math.abs(x) < 0.3) {
          const abRow = Math.floor((yN - 0.25) / 0.075);
          const abCol = Math.abs(x) < 0.12 ? 0 : 1;
          if ((abRow + abCol) % 2 === 0) z -= 0.025;
        }
        // 人魚線
        if (z > 0.3 && yN > 0.2 && yN < 0.35 && Math.abs(x) > 0.15 && Math.abs(x) < 0.4) {
          z += 0.04;
        }
        // 背肌隆起
        if (z < -0.3 && yN > 0.5 && yN < 0.85) {
          z -= 0.08 * Math.sin((yN - 0.5) / 0.35 * Math.PI);
        }
        pos.setXYZ(i, x, y, z);
      }
    },
    build() {
      const geo = toIndexed(new THREE.IcosahedronGeometry(1.0, 9));
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const yNorm = (y + 1) / 2;
        const chestWidth = 1.0 + 0.25 * Math.sin(yNorm * Math.PI);
        const waistNarrow = yNorm > 0.3 && yNorm < 0.6 ? 0.85 : 1.0;
        x *= chestWidth * waistNarrow;
        z *= 0.75;
        if (yNorm > 0.85) x *= 1.3;
        if (yNorm < 0.15) { x *= 1.15; z *= 1.1; }
        pos.setXYZ(i, x, y, z);
      }
      geo.computeVertexNormals();
      return { geo, posY: 1.5 };
    }
  },
  arm: {
    name: '手臂', icon: '💪',
    ref: {
      desc: '四肢雕刻。注意肌肉起止點和骨骼轉折。',
      tips: ['二頭肌在手臂前側、三頭肌在後側', '肘部有鷹嘴突', '手腕比前臂細'],
      parts: '三角肌 · 二頭肌 · 三頭肌 · 前臂肌群 · 腕骨',
    },
    finished(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const t = (y / 2.2 + 1) / 2; // 0=肩 1=腕
        // 二頭肌峰值（前側 z>0）
        if (z > 0 && t > 0.25 && t < 0.55) {
          const peak = Math.sin((t - 0.25) / 0.3 * Math.PI);
          z += 0.1 * peak;
        }
        // 三頭肌（後側 z<0）
        if (z < 0 && t > 0.3 && t < 0.6) {
          const peak = Math.sin((t - 0.3) / 0.3 * Math.PI);
          z -= 0.08 * peak;
        }
        // 肘部鷹嘴突
        if (z < -0.1 && t > 0.55 && t < 0.68) {
          z -= 0.05 * (1 - Math.abs(t - 0.615) / 0.065);
        }
        // 前臂肌群隆起
        if (t > 0.65 && t < 0.9 && Math.abs(x) < 0.3) {
          const forearm = Math.sin((t - 0.65) / 0.25 * Math.PI);
          const radial = x > 0 ? 1 : 0.7;
          z += 0.05 * forearm * radial * (1 - Math.abs(x) / 0.3);
        }
        pos.setXYZ(i, x, y, z);
      }
    },
    build() {
      const geo = toIndexed(new THREE.IcosahedronGeometry(0.6, 8)); // 4860 頂點
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        y *= 2.2;
        const muscleY = y / 2.2;
        if (muscleY > 0.1 && muscleY < 0.5) {
          const bulge = 1 + 0.3 * Math.sin((muscleY - 0.1) / 0.4 * Math.PI);
          x *= bulge; z *= bulge;
        }
        if (muscleY > 0.7) {
          const taper = 1 - (muscleY - 0.7) * 0.8;
          x *= taper; z *= taper;
        }
        if (muscleY < -0.7) {
          const taper = 1 + (-muscleY - 0.7) * 0.3;
          x *= taper; z *= taper;
        }
        pos.setXYZ(i, x, y, z);
      }
      geo.computeVertexNormals();
      return { geo, posY: 1.5 };
    }
  },
  hand: {
    name: '手掌', icon: '✋',
    ref: {
      desc: '細節雕刻挑戰。手指比例和关节是關鍵。',
      tips: ['中指最長、無名指次之', '拇指根部比其他手指粗', '指关节有明顯突起'],
      parts: '掌骨 · 指骨 · 拇指球 · 小指球 · 腕骨',
    },
    finished(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        // 指关节突起（y 方向週期性）
        if (y > 0.2) {
          const jointPhase = Math.sin((y - 0.2) * 8);
          z += 0.02 * jointPhase;
        }
        // 拇指球（左下隆起）
        if (x < -0.2 && y < -0.1 && y > -0.5) {
          const thenar = 0.06 * (1 - Math.abs(y + 0.3) / 0.2) * ((-x - 0.2) / 0.3);
          z += Math.max(0, thenar);
          x -= 0.03;
        }
        // 小指球（右下隆起）
        if (x > 0.2 && y < -0.1 && y > -0.4) {
          const hypo = 0.04 * (1 - Math.abs(y + 0.25) / 0.15) * ((x - 0.2) / 0.3);
          z += Math.max(0, hypo);
        }
        // 掌心中間微凹
        if (Math.abs(x) < 0.25 && y > -0.3 && y < 0.2 && z > 0) {
          z -= 0.02 * (1 - Math.abs(x) / 0.25) * (1 - Math.abs(y) / 0.25);
        }
        pos.setXYZ(i, x, y, z);
      }
    },
    build() {
      const geo = toIndexed(new THREE.IcosahedronGeometry(0.7, 8)); // 4860 頂點
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        z *= 0.4;
        if (y > 0.2) {
          const fingerExtend = 1 + (y - 0.2) * 0.8;
          y *= fingerExtend;
          if (Math.abs(x) < 0.15) x *= 1.5;
        }
        if (y < -0.2) { x *= 1.2; z *= 1.3; }
        pos.setXYZ(i, x, y, z);
      }
      geo.computeVertexNormals();
      return { geo, posY: 1.2 };
    }
  },
  // ─── AI 產生物件（有刮痕、变形、不規則表面）───
  ai_bust: {
    name: 'AI 半身像', icon: '🗿',
    ref: {
      desc: 'AI 生成的半身像，表面有刮痕和不規則变形。修整眉弓、鼻樑、唇線。',
      tips: ['用切割筆刷刮掉多餘的 AI 偽影', '平滑筆刷修飾刮痕邊緣', '整形筆刷重建五官比例'],
      parts: '眉弓 · 鼻樑 · 唇線 · 下頷 · 耳廓',
    },
    finished(pos) {
      // 完成的半身像：五官清晰、對稱
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        // 眉弓
        if (z > 0.3 && y > 0.1 && y < 0.4 && Math.abs(x) > 0.08 && Math.abs(x) < 0.5) {
          z += 0.15;
        }
        // 鼻樑
        if (z > 0.4 && Math.abs(x) < 0.2 && y > -0.2 && y < 0.3) {
          z += 0.25 * (1 - Math.abs(x) / 0.2);
        }
        // 唇線
        if (z > 0.35 && Math.abs(x) < 0.3 && y > -0.45 && y < -0.2) {
          z += 0.08;
        }
        // 下巴
        if (z > 0.25 && Math.abs(x) < 0.35 && y < -0.5) {
          z += 0.15 * ((-y - 0.5) / 0.4);
        }
        // 顴骨
        if (Math.abs(x) > 0.4 && y > -0.15 && y < 0.25 && z > 0.1) {
          x += Math.sign(x) * 0.1;
        }
        pos.setXYZ(i, x, y, z);
      }
    },
    build() {
      const geo = toIndexed(new THREE.IcosahedronGeometry(1.0, 8));
      const pos = geo.attributes.position;
      // AI 生成風格：不規則表面 + 刮痕 + 局部隆起
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const r = Math.sqrt(x*x + y*y + z*z);
        if (r < 0.01) continue;
        
        // 基本頭部形狀
        const yN = y / 1.0;
        if (yN > 0.5) { x *= 0.92; z *= 0.92; }
        if (yN < -0.4) { x *= 0.85; z *= 0.82; }
        if (z < -0.5) z *= 1.08;
        
        // AI 偽影：隨機隆起和凹陷
        const noise1 = Math.sin(x * 8.3 + y * 5.7) * Math.cos(z * 6.1 + y * 3.3);
        const noise2 = Math.sin(x * 12.7 + z * 9.1) * Math.cos(y * 7.3);
        const noise3 = Math.sin(y * 15.2 + x * 11.4) * Math.cos(z * 13.8);
        const aiNoise = noise1 * 0.06 + noise2 * 0.04 + noise3 * 0.03;
        
        // 刮痕：沿特定方向的細長凹陷
        const scratch1 = Math.exp(-((y - 0.2) * (y - 0.2)) / 0.01) * Math.sin(x * 20) * 0.04;
        const scratch2 = Math.exp(-((z + 0.3) * (z + 0.3)) / 0.015) * Math.sin(y * 18) * 0.035;
        const scratch3 = Math.exp(-((x - 0.4) * (x - 0.4)) / 0.008) * Math.sin(z * 22) * 0.03;
        
        // 局部隆起（AI 過度生成）
        const blob1 = Math.exp(-((x - 0.3) * (x - 0.3) + (y - 0.1) * (y - 0.1)) / 0.05) * 0.08;
        const blob2 = Math.exp(-((x + 0.5) * (x + 0.5) + (y + 0.3) * (y + 0.3)) / 0.04) * 0.06;
        const blob3 = Math.exp(-(z * z + (y - 0.6) * (y - 0.6)) / 0.06) * 0.05;
        
        const totalDisp = aiNoise + scratch1 + scratch2 + scratch3 + blob1 + blob2 + blob3;
        const nx = x / r, ny = y / r, nz = z / r;
        x += nx * totalDisp;
        y += ny * totalDisp;
        z += nz * totalDisp;
        
        pos.setXYZ(i, x, y, z);
      }
      geo.computeVertexNormals();
      return { geo, posY: 1.3 };
    }
  },
  ai_mask: {
    name: 'AI 面具', icon: '🎭',
    ref: {
      desc: 'AI 生成的面具，表面有裂紋和剝落。修整邊緣、重建對稱。',
      tips: ['用切割筆刷刮掉剝落碎片', '平滑筆刷修補裂紋', '整形筆刷重建面具輪廓'],
      parts: '眉弓 · 鼻樑 · 唇孔 · 邊緣 · 頰部',
    },
    finished(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        // 面具輪廓：扁平、邊緣薄
        const r = Math.sqrt(x*x + y*y);
        if (r > 0.6) {
          const edgeFade = 1 - (r - 0.6) / 0.4;
          z *= edgeFade * 0.5;
        }
        // 鼻樑突出
        if (z > 0.2 && Math.abs(x) < 0.15 && y > -0.2 && y < 0.25) {
          z += 0.15 * (1 - Math.abs(x) / 0.15);
        }
        // 唇孔
        if (Math.abs(x) < 0.25 && y > -0.35 && y < -0.1 && z > 0.1) {
          z -= 0.08;
        }
        // 眼孔
        if (Math.abs(x) > 0.15 && Math.abs(x) < 0.45 && y > 0.1 && y < 0.35 && z > 0.1) {
          z -= 0.06;
        }
        pos.setXYZ(i, x, y, z);
      }
    },
    build() {
      const geo = toIndexed(new THREE.IcosahedronGeometry(0.9, 8));
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        // 壓扁成面具
        z *= 0.35;
        // 邊緣不規則
        const r = Math.sqrt(x*x + y*y);
        const edgeNoise = Math.sin(Math.atan2(y, x) * 7) * 0.08 + Math.sin(Math.atan2(y, x) * 13) * 0.04;
        if (r > 0.5) {
          const edgeFactor = 1 + edgeNoise * (r - 0.5) / 0.4;
          x *= edgeFactor;
          y *= edgeFactor;
        }
        // AI 偽影：表面顆粒感
        const grain = Math.sin(x * 25 + y * 18) * Math.cos(z * 30 + x * 12) * 0.025;
        const crack1 = Math.exp(-((y - 0.1) * (y - 0.1)) / 0.005) * Math.sin(x * 30) * 0.03;
        const crack2 = Math.exp(-(x * x) / 0.008) * Math.sin(y * 25) * 0.025;
        // 剝落碎片（局部凸起）
        const flake1 = Math.exp(-((x - 0.4) * (x - 0.4) + (y - 0.3) * (y - 0.3)) / 0.02) * 0.05;
        const flake2 = Math.exp(-((x + 0.3) * (x + 0.3) + (y + 0.4) * (y + 0.4)) / 0.015) * 0.04;
        
        const totalDisp = grain + crack1 + crack2 + flake1 + flake2;
        const nr = Math.sqrt(x*x + y*y + z*z);
        if (nr > 0.01) {
          x += (x / nr) * totalDisp;
          y += (y / nr) * totalDisp;
          z += (z / nr) * totalDisp;
        }
        pos.setXYZ(i, x, y, z);
      }
      geo.computeVertexNormals();
      return { geo, posY: 1.2 };
    }
  },
  ai_golem: {
    name: 'AI 石像', icon: '🪨',
    ref: {
      desc: 'AI 生成的石像，表面有風化刮痕和斷裂。修整輪廓、重建肌肉。',
      tips: ['用切割筆刷刮掉風化層', '整形筆刷重建肌肉起伏', '平滑筆刷修飾斷裂邊緣'],
      parts: ' shoulder · 胸肌 · 手臂 · 腿部 · 頭部',
    },
    finished(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const yN = (y + 1.5) / 3;
        // 肩膀寬
        if (yN > 0.7) x *= 1.4;
        // 胸肌
        if (z > 0.3 && yN > 0.5 && yN < 0.75 && Math.abs(x) > 0.1) z += 0.12;
        // 腹肌
        if (z > 0.3 && yN > 0.3 && yN < 0.5 && Math.abs(x) < 0.3) {
          const row = Math.floor((yN - 0.3) / 0.05);
          if (row % 2 === 0) z += 0.04;
        }
        // 手臂
        if (Math.abs(x) > 0.8 && yN > 0.3 && yN < 0.7) x *= 1.2;
        // 腿部
        if (yN < 0.3 && Math.abs(x) < 0.5) {
          if (x > 0) x *= 1.1; else x *= 1.1;
        }
        pos.setXYZ(i, x, y, z);
      }
    },
    build() {
      const geo = toIndexed(new THREE.IcosahedronGeometry(1.3, 8));
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        // 拉長成人形
        y *= 1.8;
        const yN = (y / 1.8 + 1.3) / 2.6;
        
        // 基本人形
        if (yN > 0.7) { x *= 1.3; z *= 0.9; }  // 肩膀
        if (yN > 0.85) { x *= 0.7; z *= 0.7; }  // 頭部收窄
        if (yN < 0.25) { x *= 0.9; }  // 腿部
        
        // AI 風化：大範圍不規則
        const weather1 = Math.sin(x * 4.2 + y * 3.1) * Math.cos(z * 5.8 + y * 2.4) * 0.08;
        const weather2 = Math.sin(x * 7.5 + z * 6.3) * Math.cos(y * 4.9) * 0.05;
        
        // 刮痕：深長凹槽
        const groove1 = Math.exp(-((y - 0.5) * (y - 0.5)) / 0.02) * Math.sin(x * 12) * 0.06;
        const groove2 = Math.exp(-(z * z) / 0.03) * Math.sin(y * 10) * 0.05;
        const groove3 = Math.exp(-((x + 0.6) * (x + 0.6)) / 0.015) * Math.sin(z * 15) * 0.04;
        
        // 斷裂碎片
        const chip1 = Math.exp(-((x - 0.7) * (x - 0.7) + (y - 1.0) * (y - 1.0)) / 0.03) * 0.07;
        const chip2 = Math.exp(-((x + 0.5) * (x + 0.5) + (y + 0.8) * (y + 0.8)) / 0.025) * 0.06;
        const chip3 = Math.exp(-(z * z + (y - 1.5) * (y - 1.5)) / 0.04) * 0.05;
        
        const totalDisp = weather1 + weather2 + groove1 + groove2 + groove3 + chip1 + chip2 + chip3;
        const r = Math.sqrt(x*x + y*y + z*z);
        if (r > 0.01) {
          x += (x / r) * totalDisp;
          y += (y / r) * totalDisp;
          z += (z / r) * totalDisp;
        }
        pos.setXYZ(i, x, y, z);
      }
      geo.computeVertexNormals();
      return { geo, posY: 1.8 };
    }
  },
  ai_relic: {
    name: 'AI 遺物', icon: '🏺',
    ref: {
      desc: 'AI 生成的古代遺物，表面有刻紋和磨損。修整紋路、重建對稱。',
      tips: ['用切割筆刷加深刻紋', '整形筆刷重建磨損邊緣', '平滑筆刷修飾風化表面'],
      parts: '器身 · 器口 · 器底 · 刻紋 · 把手',
    },
    finished(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const r = Math.sqrt(x*x + z*z);
        const yN = (y + 1.2) / 2.4;
        // 器身：中間鼓、上下收
        if (r > 0.01) {
          const belly = 1 + 0.3 * Math.sin(yN * Math.PI);
          x *= belly; z *= belly;
        }
        // 器口外翻
        if (yN > 0.85) { x *= 1.2; z *= 1.2; }
        // 器底收窄
        if (yN < 0.15) { x *= 0.7; z *= 0.7; }
        // 刻紋：水平凹槽
        const band1 = Math.exp(-((y - 0.3) * (y - 0.3)) / 0.01) * 0.04;
        const band2 = Math.exp(-((y + 0.2) * (y + 0.2)) / 0.01) * 0.035;
        const band3 = Math.exp(-((y - 0.7) * (y - 0.7)) / 0.008) * 0.03;
        if (r > 0.01) {
          const scale = 1 - (band1 + band2 + band3);
          x *= scale; z *= scale;
        }
        pos.setXYZ(i, x, y, z);
      }
    },
    build() {
      const geo = toIndexed(new THREE.CylinderGeometry(0.7, 0.5, 2.4, 48, 32, false));
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const r = Math.sqrt(x*x + z*z);
        const yN = (y + 1.2) / 2.4;
        
        // 器身曲線
        if (r > 0.01) {
          const belly = 1 + 0.25 * Math.sin(yN * Math.PI);
          x *= belly; z *= belly;
        }
        
        // AI 磨損：不規則表面
        const wear1 = Math.sin(Math.atan2(z, x) * 8 + y * 5) * 0.03;
        const wear2 = Math.sin(y * 12 + Math.atan2(z, x) * 3) * 0.02;
        
        // 刻紋：垂直溝槽
        const engrave = Math.sin(Math.atan2(z, x) * 16) * 0.025 * Math.exp(-((yN - 0.5) * (yN - 0.5)) / 0.1);
        
        // 缺口
        const chip1 = Math.exp(-((y - 0.8) * (y - 0.8) + (Math.atan2(z, x) - 1.2) * (Math.atan2(z, x) - 1.2)) / 0.05) * 0.06;
        const chip2 = Math.exp(-((y + 0.5) * (y + 0.5) + (Math.atan2(z, x) + 0.8) * (Math.atan2(z, x) + 0.8)) / 0.04) * 0.05;
        
        const totalDisp = wear1 + wear2 + engrave + chip1 + chip2;
        if (r > 0.01) {
          const scale = 1 + totalDisp;
          x *= scale; z *= scale;
        }
        pos.setXYZ(i, x, y, z);
      }
      geo.computeVertexNormals();
      return { geo, posY: 1.5 };
    }
  },
  // ─── 單圖生成 3D：有錯誤凸出物須修整 ───
  ai_scan: {
    name: 'AI 掃描', icon: '📸',
    ref: {
      desc: '單張照片生成的 3D 掃描，表面有錯誤凸出物：多餘的角、片狀突起、不對稱的肉。用切割筆刷修整。',
      tips: ['用切割筆刷（小半徑、低強度）刮掉凸出物', '平滑筆刷修飾切割邊緣', '整形筆刷重建對稱轮廓'],
      parts: '頭頂角 · 頰側片 · 下巴突 · 後腦凸 · 耳部殘留',
    },
    finished(pos) {
      // 完成的掃描：乾淨表面、對稱、無凸出物
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const r = Math.sqrt(x*x + y*y + z*z);
        if (r < 0.01) continue;
        // 基本頭部形狀
        const yN = y / 1.0;
        if (yN > 0.5) { x *= 0.93; z *= 0.93; }
        if (yN < -0.4) { x *= 0.86; z *= 0.83; }
        if (z < -0.5) z *= 1.06;
        // 眉弓
        if (z > 0.35 && y > 0.12 && y < 0.4 && Math.abs(x) > 0.1 && Math.abs(x) < 0.5) {
          z += 0.1;
        }
        // 鼻樑
        if (z > 0.45 && Math.abs(x) < 0.18 && y > -0.15 && y < 0.3) {
          z += 0.2 * (1 - Math.abs(x) / 0.18);
        }
        // 下巴
        if (z > 0.25 && Math.abs(x) < 0.32 && y < -0.5) {
          z += 0.13 * ((-y - 0.5) / 0.4);
        }
        pos.setXYZ(i, x, y, z);
      }
    },
    build() {
      const geo = toIndexed(new THREE.IcosahedronGeometry(1.0, 8));
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const r = Math.sqrt(x*x + y*y + z*z);
        if (r < 0.01) continue;
        
        // 基本頭部形狀
        const yN = y / 1.0;
        if (yN > 0.5) { x *= 0.93; z *= 0.93; }
        if (yN < -0.4) { x *= 0.86; z *= 0.83; }
        if (z < -0.5) z *= 1.06;
        
        const nx = x / r, ny = y / r, nz = z / r;
        
        // ─── 錯誤凸出物 1：頭頂多餘的角 ───
        // 位置：頭頂偏右後
        const hornDist = Math.sqrt(
          (x - 0.25) * (x - 0.25) + 
          (y - 0.85) * (y - 0.85) + 
          (z + 0.3) * (z + 0.3)
        );
        const horn = Math.exp(-hornDist * hornDist / 0.06) * 0.45;
        
        // ─── 錯誤凸出物 2：左頰片狀突起 ───
        // 位置：左頰外側，扁平片狀
        const cheekDist = Math.sqrt(
          (x + 0.6) * (x + 0.6) + 
          (y - 0.05) * (y - 0.05) + 
          (z - 0.2) * (z - 0.2)
        );
        const cheekFlake = Math.exp(-cheekDist * cheekDist / 0.05) * 0.35;
        // 片狀：只向外推，不影響切向
        const cheekNx = (x + 0.6) / Math.max(0.01, cheekDist);
        const cheekNy = (y - 0.05) / Math.max(0.01, cheekDist);
        const cheekNz = (z - 0.2) / Math.max(0.01, cheekDist);
        
        // ─── 錯誤凸出物 3：下巴突（不對稱的肉）───
        const chinDist = Math.sqrt(
          (x - 0.15) * (x - 0.15) + 
          (y + 0.7) * (y + 0.7) + 
          (z - 0.4) * (z - 0.4)
        );
        const chinBlob = Math.exp(-chinDist * chinDist / 0.04) * 0.38;
        
        // ─── 錯誤凸出物 4：後腦凸（掃描偽影）───
        const backDist = Math.sqrt(
          x * x + 
          (y - 0.3) * (y - 0.3) + 
          (z + 0.75) * (z + 0.75)
        );
        const backBump = Math.exp(-backDist * backDist / 0.07) * 0.32;
        
        // ─── 錯誤凸出物 5：右耳殘留（多餘的片）───
        const earDist = Math.sqrt(
          (x - 0.75) * (x - 0.75) + 
          (y - 0.1) * (y - 0.1) + 
          z * z
        );
        const earFlake = Math.exp(-earDist * earDist / 0.035) * 0.30;
        
        // ─── 錯誤凸出物 6：額頭小角 ───
        const foreheadDist = Math.sqrt(
          (x + 0.1) * (x + 0.1) + 
          (y - 0.6) * (y - 0.6) + 
          (z - 0.6) * (z - 0.6)
        );
        const foreheadHorn = Math.exp(-foreheadDist * foreheadDist / 0.025) * 0.28;
        
        // ─── 掃描噪點：細小不規則 ───
        const scanNoise = Math.sin(x * 18 + y * 12) * Math.cos(z * 15 + x * 8) * 0.015;
        
        // 套用到頂點
        x += nx * (horn + chinBlob + backBump + scanNoise);
        y += ny * (horn + chinBlob + backBump + scanNoise);
        z += nz * (horn + chinBlob + backBump + scanNoise);
        
        // 片狀突起：只沿法線向外推
        x += cheekNx * cheekFlake;
        y += cheekNy * cheekFlake;
        z += cheekNz * cheekFlake;
        x += (x - 0.75) / Math.max(0.01, earDist) * earFlake;
        y += (y - 0.1) / Math.max(0.01, earDist) * earFlake;
        z += z / Math.max(0.01, earDist) * earFlake;
        x += nx * foreheadHorn;
        y += ny * foreheadHorn;
        z += nz * foreheadHorn;
        
        pos.setXYZ(i, x, y, z);
      }
      geo.computeVertexNormals();
      
      // ─── 缺陷 Highlight：用頂點顏色標記需修整的凸出物 ───
      // 注意：用原始球面方向計算 defect，不用变形後的位置
      const colors = new Float32Array(pos.count * 3);
      const baseColor = { r: 0.83, g: 0.58, b: 0.42 };  // 正常黏土色
      const defectColor = { r: 1.0, g: 0.25, b: 0.2 };   // 紅色 = 需修整
      const warnColor = { r: 1.0, g: 0.6, b: 0.1 };      // 橙色 = 輕微
      
      for (let i = 0; i < pos.count; i++) {
        // 用原始球面座標計算 defect（变形前的方向）
        const ox = pos.getX(i), oy = pos.getY(i), oz = pos.getZ(i);
        const or_ = Math.sqrt(ox*ox + oy*oy + oz*oz);
        // 原始方向（正規化到單位球）
        const dx = ox / Math.max(0.01, or_), dy = oy / Math.max(0.01, or_), dz = oz / Math.max(0.01, or_);
        // 把缺陷中心也投影到單位球上比較
        const hx = 0.25, hy = 0.85, hz = -0.3;
        const hr = Math.sqrt(hx*hx + hy*hy + hz*hz);
        const hdx = hx/hr, hdy = hy/hr, hdz = hz/hr;
        
        // 計算每個凸出物的影響（用方向距離）
        let defectLevel = 0;
        
        // 頭頂角（方向距離）
        const hornDot = dx*hdx + dy*hdy + dz*hdz;
        const hornAngDist = Math.acos(Math.max(-1, Math.min(1, hornDot)));
        defectLevel = Math.max(defectLevel, Math.exp(-hornAngDist*hornAngDist/0.15));
        
        // 頰側片
        const cx_ = -0.6, cy_ = 0.05, cz_ = 0.2;
        const cr_ = Math.sqrt(cx_*cx_+cy_*cy_+cz_*cz_);
        const cheekDot = dx*(cx_/cr_) + dy*(cy_/cr_) + dz*(cz_/cr_);
        const cheekAng = Math.acos(Math.max(-1, Math.min(1, cheekDot)));
        defectLevel = Math.max(defectLevel, Math.exp(-cheekAng*cheekAng/0.12));
        
        // 下巴突
        const bx_ = 0.15, by_ = -0.7, bz_ = 0.4;
        const br_ = Math.sqrt(bx_*bx_+by_*by_+bz_*bz_);
        const chinDot = dx*(bx_/br_) + dy*(by_/br_) + dz*(bz_/br_);
        const chinAng = Math.acos(Math.max(-1, Math.min(1, chinDot)));
        defectLevel = Math.max(defectLevel, Math.exp(-chinAng*chinAng/0.10));
        
        // 後腦凸
        const backDot = dx*0 + dy*(0.3/0.81) + dz*(-0.75/0.81);
        const backAng = Math.acos(Math.max(-1, Math.min(1, backDot)));
        defectLevel = Math.max(defectLevel, Math.exp(-backAng*backAng/0.18));
        
        // 耳部殘留
        const earDot = dx*(0.75/0.76) + dy*(0.1/0.76) + dz*0;
        const earAng = Math.acos(Math.max(-1, Math.min(1, earDot)));
        defectLevel = Math.max(defectLevel, Math.exp(-earAng*earAng/0.08));
        
        // 額頭小角
        const fhDot = dx*(-0.1/0.85) + dy*(0.6/0.85) + dz*(0.6/0.85);
        const fhAng = Math.acos(Math.max(-1, Math.min(1, fhDot)));
        defectLevel = Math.max(defectLevel, Math.exp(-fhAng*fhAng/0.06));
        
        // 混合顏色
        let cr, cg, cb;
        if (defectLevel > 0.5) {
          // 嚴重缺陷：紅色
          const t = (defectLevel - 0.5) / 0.5;
          cr = baseColor.r + (defectColor.r - baseColor.r) * t;
          cg = baseColor.g + (defectColor.g - baseColor.g) * t;
          cb = baseColor.b + (defectColor.b - baseColor.b) * t;
        } else if (defectLevel > 0.2) {
          // 輕微缺陷：橙色過渡
          const t = (defectLevel - 0.2) / 0.3;
          cr = baseColor.r + (warnColor.r - baseColor.r) * t;
          cg = baseColor.g + (warnColor.g - baseColor.g) * t;
          cb = baseColor.b + (warnColor.b - baseColor.b) * t;
        } else {
          cr = baseColor.r; cg = baseColor.g; cb = baseColor.b;
        }
        
        colors[i*3] = cr;
        colors[i*3+1] = cg;
        colors[i*3+2] = cb;
      }
      
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      
      return { geo, posY: 1.3 };
    }
  },
  cube: {
    name: '方塊', icon: '◼',
    ref: {
      desc: '硬表面雕刻練習。练習直線和平面過渡。',
      tips: ['用壓平筆刷做出平面', '切割筆刷刻出硬邊緣', '整形筆刷做出倒角'],
      parts: '頂面 · 側面 · 邊緣 · 倒角',
    },
    finished(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        // 邊緣倒角：靠近邊的頂點往內縮
        const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
        const edgeX = Math.max(0, ax - 0.7) / 0.2;
        const edgeY = Math.max(0, ay - 0.7) / 0.2;
        const edgeZ = Math.max(0, az - 0.7) / 0.2;
        const edgeFactor = Math.min(1, edgeX + edgeY + edgeZ);
        if (edgeFactor > 0) {
          const shrink = 1 - edgeFactor * 0.08;
          x *= shrink; y *= shrink; z *= shrink;
        }
        // 表面微凹（面板感）
        const faceDist = Math.min(
          Math.abs(ax - 0.9), Math.abs(ay - 0.9), Math.abs(az - 0.9)
        );
        if (faceDist < 0.15) {
          const push = 0.02 * (1 - faceDist / 0.15);
          if (ax >= ay && ax >= az) x -= Math.sign(x) * push;
          else if (ay >= az) y -= Math.sign(y) * push;
          else z -= Math.sign(z) * push;
        }
        pos.setXYZ(i, x, y, z);
      }
    },
    build() {
      const geo = toIndexed(new THREE.BoxGeometry(1.8, 1.8, 1.8, 12, 12, 12));
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const r = Math.sqrt(x*x + y*y + z*z);
        if (r > 0.01) {
          const target = 1.2;
          const blend = 0.3;
          const factor = blend + (1 - blend) * (r / target);
          pos.setXYZ(i, x * factor, y * factor, z * factor);
        }
      }
      geo.computeVertexNormals();
      return { geo, posY: 1.2 };
    }
  },
  cylinder: {
    name: '圓柱', icon: '⬮',
    ref: {
      desc: '對稱形體練習。练習圆周對稱和頂底過渡。',
      tips: ['用 X 軸對稱保持圓周一致', '頂底收口用平滑筆刷', '側面起伏用整形筆刷'],
      parts: '頂面 · 底面 · 側面 · 边缘',
    },
    finished(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const r = Math.sqrt(x*x + z*z);
        if (r < 0.01) continue;
        const angle = Math.atan2(z, x);
        // 垂直浮雕條紋
        const stripe = Math.sin(angle * 8) * 0.03;
        const yFade = 1 - Math.abs(y) / 1.2;
        const scale = 1 + stripe * Math.max(0, yFade);
        x *= scale; z *= scale;
        // 頂部收口平滑
        if (y > 1.0) {
          const t = (y - 1.0) / 0.2;
          const capFactor = 1 - t * t * 0.15;
          x *= capFactor; z *= capFactor;
        }
        pos.setXYZ(i, x, y, z);
      }
    },
    build() {
      const geo = toIndexed(new THREE.CylinderGeometry(0.8, 0.8, 2.4, 32, 20, false));
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        const yNorm = (y + 1.2) / 2.4;
        if (yNorm > 0.8) {
          const taper = 1 - (yNorm - 0.8) * 1.5;
          pos.setX(i, pos.getX(i) * taper);
          pos.setZ(i, pos.getZ(i) * taper);
        }
      }
      geo.computeVertexNormals();
      return { geo, posY: 1.5 };
    }
  },
  torus: {
    name: '環形', icon: '◎',
    ref: {
      desc: '曲面雕刻練習。练習連續曲面和內外部過渡。',
      tips: ['內圈用切割筆刷刻出凹槽', '外圈用整形筆刷堆出体积', '注意曲面連續性'],
      parts: '內圈 · 外圈 · 頂面 · 底面',
    },
    finished(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        // 外圈堆高、內圈刻凹槽
        const mainR = Math.sqrt(x*x + z*z);
        const tubeR = Math.sqrt((mainR - 1.0) ** 2 + y*y);
        if (tubeR > 0.01) {
          const outward = (mainR - 1.0) / tubeR;
          const up = y / tubeR;
          // 外側（outward > 0）堆高
          if (outward > 0.3) {
            const bump = 0.04 * outward;
            x += (x / mainR) * bump;
            z += (z / mainR) * bump;
          }
          // 內側刻槽
          if (outward < -0.3) {
            const groove = -0.03 * Math.abs(outward);
            x += (x / mainR) * groove;
            z += (z / mainR) * groove;
          }
          // 頂部装饰紋
          if (up > 0.5) {
            const纹 = Math.sin(mainR * 12) * 0.015;
            y += 纹 * up;
          }
        }
        pos.setXYZ(i, x, y, z);
      }
    },
    build() {
      const geo = toIndexed(new THREE.TorusGeometry(1.0, 0.4, 32, 48));
      geo.computeVertexNormals();
      return { geo, posY: 1.2 };
    }
  },
};

// ─── 建立雕刻網格 ───
let currentModelName = 'sphere';

function createSculptMesh(modelName = 'sphere') {
  // 移除舊的
  if (mesh) {
    scene.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();
    if (mesh._wireMesh) {
      scene.remove(mesh._wireMesh);
      mesh._wireMesh.geometry.dispose();
      mesh._wireMesh.material.dispose();
    }
    if (mesh._innerMesh) {
      scene.remove(mesh._innerMesh);
      mesh._innerMesh.geometry.dispose();
      mesh._innerMesh.material.dispose();
    }
  }
  
  const def = MODEL_DEFS[modelName] || MODEL_DEFS.sphere;
  const { geo, posY } = def.build();
  
  // 材質 — 實心黏土質感（雙面渲染，內部也看得到）
  // 如果幾何有頂點顏色（缺陷 Highlight），啟用 vertexColors
  const hasVertexColors = !!geo.attributes.color;
  const material = new THREE.MeshStandardMaterial({
    color: hasVertexColors ? 0xffffff : 0xd4956b,
    vertexColors: hasVertexColors,
    roughness: 0.75,
    metalness: 0.02,
    flatShading: false,
    side: THREE.DoubleSide,
  });

  mesh = new THREE.Mesh(geo, material);
  mesh.position.y = posY;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);
  
  // 內部核心 — 用同一幾何縮小，確保實心感跟隨变形
  const innerGeo = geo.clone();
  const innerMat = new THREE.MeshStandardMaterial({
    color: 0xb87a5a,
    roughness: 0.9,
    metalness: 0.0,
    side: THREE.BackSide,
  });
  const innerMesh = new THREE.Mesh(innerGeo, innerMat);
  innerMesh.position.y = posY;
  innerMesh.scale.setScalar(0.85);
  scene.add(innerMesh);
  mesh._innerMesh = innerMesh;

  // 儲存原始頂點位置
  originalPositions = geo.attributes.position.array.slice();
  
  // 線框叠加
  const wireMat = new THREE.MeshBasicMaterial({
    color: 0x4fc3f7,
    wireframe: true,
    transparent: true,
    opacity: 0.04,
  });
  const wireMesh = new THREE.Mesh(geo, wireMat);
  wireMesh.position.copy(mesh.position);
  scene.add(wireMesh);
  mesh._wireMesh = wireMesh;
  
  // 重置狀態
  currentModelName = modelName;
  state.currentModel = modelName;
  state.undoStack = [];
  state.redoStack = [];
  neighborMap = null;
  mirrorMap = null;
  updateStats();
  updateMeshInfo();
}

function updateMeshInfo() {
  const def = MODEL_DEFS[currentModelName] || MODEL_DEFS.sphere;
  const meshTypeEl = document.getElementById('mesh-type');
  const meshDetailEl = document.getElementById('mesh-detail');
  if (meshTypeEl) meshTypeEl.textContent = def.name;
  if (meshDetailEl) {
    const pos = mesh.geometry.attributes.position;
    meshDetailEl.textContent = pos.count.toLocaleString() + ' 頂點';
  }
}

// ─── 參考圖 3D 預覽系統 ───

let refRenderer, refScene, refCamera, refMesh, refWireMesh;
let refSyncMode = true;  // true = 跟主視角同步, false = 固定視角
let refViewPreset = 'sync'; // sync | front | side | top
let refAutoRotate = false;

function initRefRenderer() {
  const canvas = document.getElementById('ref-canvas');
  const wrap = canvas.parentElement;
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  
  refRenderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  refRenderer.setSize(w, h);
  refRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  refRenderer.setClearColor(0x0a0a1e, 0.6);
  
  refScene = new THREE.Scene();
  
  refCamera = new THREE.PerspectiveCamera(40, w / h, 0.1, 50);
  refCamera.position.set(3, 2, 3);
  refCamera.lookAt(0, 0.5, 0);
  
  // 燈光（跟主場景類似但簡化）
  const ambient = new THREE.AmbientLight(0x404060, 0.8);
  refScene.add(ambient);
  const dirLight = new THREE.DirectionalLight(0xffeedd, 1.2);
  dirLight.position.set(3, 5, 3);
  refScene.add(dirLight);
  const fillLight = new THREE.DirectionalLight(0x8888ff, 0.3);
  fillLight.position.set(-2, 1, -2);
  refScene.add(fillLight);
  
  // 地面網格
  const grid = new THREE.GridHelper(6, 12, 0x333355, 0x222244);
  grid.position.y = -0.01;
  refScene.add(grid);
}

function updateRefMesh() {
  // 移除舊的
  if (refMesh) {
    refScene.remove(refMesh);
    refMesh.geometry.dispose();
    refMesh.material.dispose();
  }
  if (refWireMesh) {
    refScene.remove(refWireMesh);
    refWireMesh.geometry.dispose();
    refWireMesh.material.dispose();
  }
  
  // 用當前模型建立「完成態」幾何（獨立於主 mesh，雕刻不影響）
  const def = MODEL_DEFS[currentModelName];
  if (!def) return;
  
  const { geo, posY } = def.build();
  
  // 套完成態變形
  if (def.finished) {
    def.finished(geo.attributes.position);
    geo.computeVertexNormals();
  }
  
  const mat = new THREE.MeshStandardMaterial({
    color: 0xd4956b,
    roughness: 0.75,
    metalness: 0.02,
  });
  
  refMesh = new THREE.Mesh(geo, mat);
  refMesh.position.y = posY;
  refScene.add(refMesh);
  
  // 線框
  const wireMat = new THREE.MeshBasicMaterial({
    color: 0x4fc3f7,
    wireframe: true,
    transparent: true,
    opacity: 0.06,
  });
  refWireMesh = new THREE.Mesh(geo.clone(), wireMat);
  refWireMesh.position.y = posY;
  refScene.add(refWireMesh);
}

function syncRefGeometry() {
  if (!refMesh || !mesh) return;
  const srcPos = mesh.geometry.attributes.position;
  const refPos = refMesh.geometry.attributes.position;
  if (srcPos.count === refPos.count) {
    refPos.array.set(srcPos.array);
    refPos.needsUpdate = true;
    refMesh.geometry.computeVertexNormals();
    if (refWireMesh) {
      refWireMesh.geometry.attributes.position.array.set(srcPos.array);
      refWireMesh.geometry.attributes.position.needsUpdate = true;
    }
  }
}

function setRefView(preset) {
  refViewPreset = preset;
  refSyncMode = (preset === 'sync');
  
  // 更新按鈕狀態
  document.querySelectorAll('.ref-view-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === preset);
  });
}

function renderRefPreview() {
  if (!refRenderer || refCollapsed) return;
  
  if (refSyncMode && mesh) {
    // 跟主視角同步：複製主相機的位置和朝向
    refCamera.position.copy(camera.position);
    refCamera.quaternion.copy(camera.quaternion);
    // 調整 target 到模型中心
    const modelY = mesh.position.y;
    refCamera.lookAt(0, modelY, 0);
  } else {
    // 固定視角
    const modelY = mesh ? mesh.position.y : 1.0;
    const dist = 4;
    switch (refViewPreset) {
      case 'front':
        refCamera.position.set(0, modelY, dist);
        break;
      case 'side':
        refCamera.position.set(dist, modelY, 0);
        break;
      case 'top':
        refCamera.position.set(0, modelY + dist, 0.01);
        break;
      default:
        refCamera.position.set(3, modelY + 1.5, 3);
    }
    refCamera.lookAt(0, modelY, 0);
  }
  
  // 自動旋轉（固定視角模式下）
  if (!refSyncMode && refAutoRotate && refMesh) {
    refMesh.rotation.y += 0.005;
    if (refWireMesh) refWireMesh.rotation.y = refMesh.rotation.y;
  }
  
  refRenderer.render(refScene, refCamera);
}

let refCollapsed = false;

function updateRefPanel(modelName) {
  const def = MODEL_DEFS[modelName];
  if (!def || !def.ref) return;
  
  document.getElementById('ref-name').textContent = def.name;
  document.getElementById('ref-desc').textContent = def.ref.desc;
  
  const tipsEl = document.getElementById('ref-tips');
  tipsEl.innerHTML = def.ref.tips.map(t => `<li>• ${t}</li>`).join('');
  
  document.getElementById('ref-parts').innerHTML = 
    `关键部位: <span>${def.ref.parts}</span>`;
  
  // 更新 3D 預覽
  updateRefMesh();
}

function toggleRefPanel() {
  const panel = document.getElementById('ref-panel');
  refCollapsed = !refCollapsed;
  panel.classList.toggle('collapsed', refCollapsed);
  // 展開時重新計算尺寸
  if (!refCollapsed && refRenderer) {
    const wrap = document.getElementById('ref-canvas').parentElement;
    refRenderer.setSize(wrap.clientWidth, wrap.clientHeight);
    refCamera.aspect = wrap.clientWidth / wrap.clientHeight;
    refCamera.updateProjectionMatrix();
  }
}

function switchModel(modelName) {
  createSculptMesh(modelName);
  // 更新按鈕狀態
  document.querySelectorAll('.model-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.model === modelName);
  });
  updateRefPanel(modelName);
  updateTutorialForModel(modelName);
  showTooltip(`切換到: ${MODEL_DEFS[modelName]?.name || modelName}`);
}

// ─── 筆刷指示器 ───
function createBrushIndicator() {
  const ringGeo = new THREE.RingGeometry(0.95, 1.0, 64);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x4fc3f7,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.6,
    depthTest: false,
  });
  brushIndicator = new THREE.Mesh(ringGeo, ringMat);
  brushIndicator.renderOrder = 999;
  brushIndicator.visible = false;
  scene.add(brushIndicator);
}

// ─── 事件處理 ───
let wheelZoomTimer = null;

function setupEvents() {
  // 滑鼠移動 → 更新筆刷指示器
  let lastMouseX = 0, lastMouseY = 0;
  canvas.addEventListener('mousemove', (e) => {
    const dx = e.clientX - lastMouseX;
    const dy = e.clientY - lastMouseY;
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;
    
    updateMouse(e);
    updateBrushIndicator();
    
    if (state.isSculpting) {
      // 累計拖曳距離，用於筆觸衰減
      state.strokeDistance += Math.sqrt(dx * dx + dy * dy);
      // 衰減：拖越遠筆刷越弱（30px 後開始衰減，150px 後只剩 10%）
      state.strokeDecay = Math.max(0.1, 1.0 - state.strokeDistance / 150);
      sculpt();
    }
  });

  // 滑鼠按下 → 開始雕刻
  // Blender: 左鍵 = 筆刷, Shift+左鍵 = 直線筆刷, Ctrl+左鍵 = 反轉筆刷
  canvas.addEventListener('mousedown', (e) => {
    if (e.button === 0) {
      e.preventDefault();
      state.isSculpting = true;
      state.strokeInvert = e.ctrlKey || e.metaKey;   // Ctrl = 反轉筆刷
      state.strokeLinear = e.shiftKey;                // Shift = 直線筆刷
      state.strokeStart = null;
      state.strokeDistance = 0;
      state.strokeDecay = 1.0;
      lastMouseX = e.clientX;
      lastMouseY = e.clientY;
      pushUndo();
      updateMouse(e);
      if (state.strokeLinear) {
        // 記錄直線起點
        raycaster.setFromCamera(mouse, camera);
        const hits = raycaster.intersectObject(mesh);
        if (hits.length > 0) {
          state.strokeStart = hits[0].point.clone();
          mesh.worldToLocal(state.strokeStart);
        }
      }
      sculpt();
    }
  });

  // 滑鼠放開 → 停止雕刻
  canvas.addEventListener('mouseup', (e) => {
    if (e.button === 0) {
      state.isSculpting = false;
      state.brushHits = [];
      state.brushWeights = [];
      state.strokeInvert = false;
      state.strokeLinear = false;
      state.strokeStart = null;
    }
  });

  // 觸控
  canvas.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1) {
      e.preventDefault();
      state.isSculpting = true;
      pushUndo();
      const touch = e.touches[0];
      updateMouseFromTouch(touch);
      sculpt();
    }
  }, { passive: false });

  canvas.addEventListener('touchmove', (e) => {
    if (e.touches.length === 1 && state.isSculpting) {
      e.preventDefault();
      updateMouseFromTouch(e.touches[0]);
      updateBrushIndicator();
      sculpt();
    }
  }, { passive: false });

  canvas.addEventListener('touchend', () => {
    state.isSculpting = false;
    state.brushHits = [];
    state.brushWeights = [];
    state.strokeInvert = false;
    state.strokeLinear = false;
    state.strokeStart = null;
  });

  // 鍵盤快捷鍵 — Blender 風格
  window.addEventListener('keydown', (e) => {
    // 如果在輸入框裡就跳過
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    // ─── 工具切換（數字鍵，同 Blender 筆刷選擇）───
    const toolMap = { '1': 'inflate', '2': 'smooth', '3': 'crease', '4': 'grab', '5': 'flatten' };
    if (toolMap[e.key] && !e.ctrlKey && !e.metaKey && !e.altKey) {
      selectTool(toolMap[e.key]);
      e.preventDefault();
      return;
    }

    // ─── Shift 組合鍵 ───
    if (e.shiftKey && !e.ctrlKey && !e.metaKey) {
      switch (e.key.toLowerCase()) {
        case 'r':  // Shift+R: 筆刷大小 +
          adjustRadius(0.05);
          showTooltip(`半徑: ${state.radius.toFixed(2)}`);
          e.preventDefault();
          return;
        case 'f':  // Shift+F: 筆刷強度 +
          adjustStrength(0.01);
          showTooltip(`強度: ${state.strength.toFixed(2)}`);
          e.preventDefault();
          return;
        case 'c':  // Shift+C: 重設視角
          resetCamera();
          showTooltip('視角重設');
          e.preventDefault();
          return;
        case 'd':  // Shift+D: 筆刷重複（自動雕刻模式）
          toggleAutoStroke();
          e.preventDefault();
          return;
        case 'm':  // Shift+M: 上一個模型
          cycleModel(-1);
          e.preventDefault();
          return;
      }
    }

    // ─── 無修饰鍵 ───
    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      switch (e.key.toLowerCase()) {
        case 'x':  // X: X 軸對稱
          toggleMirrorAxis('x');
          e.preventDefault();
          return;
        case 'y':  // Y: Y 軸對稱
          toggleMirrorAxis('y');
          e.preventDefault();
          return;
        case 'z':  // Z: Z 軸對稱
          toggleMirrorAxis('z');
          e.preventDefault();
          return;
        case 'f':  // F: 線框顯示/隱藏
          toggleWireframe();
          showTooltip(state.wireframeVisible ? '線框: 開' : '線框: 關');
          e.preventDefault();
          return;
        case 'h':  // H: 隱藏/顯示筆刷指示器
          toggleBrushIndicator();
          showTooltip(state.brushVisible ? '筆刷指示器: 開' : '筆刷指示器: 關');
          e.preventDefault();
          return;
        case 'n':  // N: 側欄（統計面板）
          togglePanel('mesh-stats');
          e.preventDefault();
          return;
        case 't':  // T: 工具列
          togglePanel('tool-panel');
          e.preventDefault();
          return;
        case '.':  // . : 筆刷設定面板
          togglePanel('brush-panel');
          e.preventDefault();
          return;
        case 'a':  // A: 重置模型
          resetMesh();
          showTooltip('模型已重置');
          e.preventDefault();
          return;
        case 'u':  // U: Undo
          undo();
          showTooltip('Undo');
          e.preventDefault();
          return;
        case '[':  // [ : 筆刷大小 -
          adjustRadius(-0.05);
          showTooltip(`半徑: ${state.radius.toFixed(2)}`);
          e.preventDefault();
          return;
        case ']':  // ] : 筆刷大小 +
          adjustRadius(0.05);
          showTooltip(`半徑: ${state.radius.toFixed(2)}`);
          e.preventDefault();
          return;
        case '-':  // - : 強度 -
          adjustStrength(-0.01);
          showTooltip(`強度: ${state.strength.toFixed(2)}`);
          e.preventDefault();
          return;
        case '=':  // = (或 +): 強度 +
          adjustStrength(0.01);
          showTooltip(`強度: ${state.strength.toFixed(2)}`);
          e.preventDefault();
          return;
        case '?':  // ?: 操作參考
          toggleControlsRef();
          e.preventDefault();
          return;
        case 'm':  // M: 下一個模型
          cycleModel(1);
          e.preventDefault();
          return;
        case 'M':  // Shift+M: 上一個模型
          cycleModel(-1);
          e.preventDefault();
          return;
      }
    }

    // ─── Ctrl 組合鍵 ───
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey) {
      switch (e.key.toLowerCase()) {
        case 'z':  // Ctrl+Z: Undo
          undo();
          showTooltip('Undo');
          e.preventDefault();
          return;
        case 'y':  // Ctrl+Y: Redo
          redo();
          showTooltip('Redo');
          e.preventDefault();
          return;
      }
    }

    // ─── Shift+Ctrl+Z: Redo ───
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z') {
      redo();
      showTooltip('Redo');
      e.preventDefault();
      return;
    }
  });

  // 滾輪 → Blender 風格：一般 = 縮放, Shift = 筆刷強度, Alt = 筆刷大小
  // 用 capture phase 确保在 OrbitControls 之前處理
  canvas.addEventListener('wheel', (e) => {
    if (e.shiftKey || e.altKey) {
      // Shift/Alt 時攔截，不讓 OrbitControls 看到
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.shiftKey) {
        adjustStrength(e.deltaY > 0 ? -0.005 : 0.005);
        showTooltip(`強度: ${state.strength.toFixed(3)}`);
      } else {
        adjustRadius(e.deltaY > 0 ? -0.05 : 0.05);
        showTooltip(`半徑: ${state.radius.toFixed(2)}`);
      }
    }
    // 一般滾輪：不攔截，讓 OrbitControls 處理縮放
  }, { capture: true, passive: false });

  // 視窗大小
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // 工具按鈕
  document.querySelectorAll('.tool-btn').forEach(btn => {
    btn.addEventListener('click', () => selectTool(btn.dataset.tool));
  });

  // 模型選擇按鈕
  document.querySelectorAll('.model-btn').forEach(btn => {
    btn.addEventListener('click', () => switchModel(btn.dataset.model));
  });

  // 參考圖面板折疊
  document.getElementById('ref-header').addEventListener('click', toggleRefPanel);

  // 參考圖視角按鈕
  document.querySelectorAll('.ref-view-btn').forEach(btn => {
    btn.addEventListener('click', () => setRefView(btn.dataset.view));
  });

  // 操作參考面板
  document.getElementById('controls-toggle').addEventListener('click', toggleControlsRef);
  document.getElementById('controls-ref-close').addEventListener('click', toggleControlsRef);

  // 示範步驟面板
  document.getElementById('tut-header').addEventListener('click', toggleTutorialPanel);
  document.getElementById('tut-prev').addEventListener('click', tutorialPrev);
  document.getElementById('tut-next').addEventListener('click', tutorialNext);
  document.getElementById('tut-play').addEventListener('click', tutorialPlay);
  document.getElementById('tut-reset').addEventListener('click', tutorialReset);

  // 筆刷控制面板
  document.getElementById('brush-radius').addEventListener('input', (e) => {
    state.radius = parseFloat(e.target.value);
    document.getElementById('radius-val').textContent = state.radius.toFixed(2);
    updateBrushIndicator();
  });
  document.getElementById('brush-strength').addEventListener('input', (e) => {
    state.strength = parseFloat(e.target.value);
    document.getElementById('strength-val').textContent = state.strength.toFixed(2);
  });
  document.getElementById('brush-mirror').addEventListener('input', (e) => {
    // 滑桿 0=Off, 1=X only
    if (e.target.value === '1') {
      state.mirror = { x: true, y: false, z: false };
      document.getElementById('mirror-val').textContent = 'X';
    } else {
      state.mirror = { x: false, y: false, z: false };
      document.getElementById('mirror-val').textContent = 'Off';
    }
  });

  // 開始按鈕
  document.getElementById('start-btn').addEventListener('click', () => {
    document.getElementById('ready-screen').style.display = 'none';
    canvas.focus();
  });
}

function updateMouse(e) {
  mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
}

function updateMouseFromTouch(touch) {
  mouse.x = (touch.clientX / window.innerWidth) * 2 - 1;
  mouse.y = -(touch.clientY / window.innerHeight) * 2 + 1;
}

// ─── 筆刷指示器更新 ───
function updateBrushIndicator() {
  raycaster.setFromCamera(mouse, camera);
  const intersects = raycaster.intersectObject(mesh);
  
  if (intersects.length > 0) {
    brushIndicator.visible = true;
    brushIndicator.position.copy(intersects[0].point);
    brushIndicator.position.y += 0.01;
    
    // 面向相機
    brushIndicator.lookAt(camera.position);
    
    // 調整大小
    const scale = state.radius;
    brushIndicator.scale.set(scale, scale, scale);
    
    // 顏色根據工具
    const colors = {
      inflate: 0x4fc3f7,
      smooth: 0x66bb6a,
      crease: 0xff7043,
      grab: 0xffd54f,
      flatten: 0xba68c8,
    };
    brushIndicator.material.color.setHex(colors[state.tool] || 0x4fc3f7);
  } else {
    brushIndicator.visible = false;
  }
}

// ─── 雕刻核心 ───
let sculptFrameCount = 0;

function sculpt() {
  sculptFrameCount++;
  // 每 10 幀重建鏡像映射（頂點移動後舊映射會失效）
  if (sculptFrameCount % 10 === 0) {
    mirrorMap = null;
  }
  
  raycaster.setFromCamera(mouse, camera);
  const intersects = raycaster.intersectObject(mesh);
  
  if (intersects.length === 0) return;
  
  intersectPoint.copy(intersects[0].point);
  // 轉換到 mesh local 空間
  mesh.worldToLocal(intersectPoint);
  
  // Shift+左鍵 = 直線筆刷：把作用點投影到起點→當前點的直線上
  if (state.strokeLinear && state.strokeStart) {
    const start = state.strokeStart;
    const end = intersectPoint;
    const dir = new THREE.Vector3().subVectors(end, start);
    const len = dir.length();
    if (len > 0.001) {
      dir.normalize();
      // 找直線上離當前交點最近的點
      const toPoint = new THREE.Vector3().subVectors(end, start);
      const t = Math.max(0, Math.min(len, toPoint.dot(dir)));
      intersectPoint.copy(start).addScaledVector(dir, t);
    }
  }
  
  const pos = mesh.geometry.attributes.position;
  const norm = mesh.geometry.attributes.normal;
  const positions = pos.array;
  const normals = norm.array;
  
  // 找筆刷範圍內的頂點
  const hits = [];
  const weights = [];
  const r2 = state.radius * state.radius;
  
  for (let i = 0; i < pos.count; i++) {
    const vx = positions[i * 3];
    const vy = positions[i * 3 + 1];
    const vz = positions[i * 3 + 2];
    
    const dx = vx - intersectPoint.x;
    const dy = vy - intersectPoint.y;
    const dz = vz - intersectPoint.z;
    const dist2 = dx * dx + dy * dy + dz * dz;
    
    if (dist2 < r2) {
      // 平滑衰減（cosine falloff）
      const dist = Math.sqrt(dist2);
      const t = dist / state.radius;
      const weight = 0.5 * (1 + Math.cos(Math.PI * t)); // cosine falloff
      hits.push(i);
      weights.push(weight);
    }
  }
  
  if (hits.length === 0) return;
  
  // 应用笔刷
  // Ctrl+左鍵 = 反轉筆刷效果（同 Blender）
  // 筆觸衰減：拖越遠越弱，防止頂點無限堆疊飛出
  const baseStrength = state.strokeInvert ? -state.strength : state.strength;
  const strength = baseStrength * state.strokeDecay;
  const tool = state.tool;
  const maxDisp = state.radius * 0.025; // 每頂點每幀最大位移（防止累積飛出）
  
  // 平滑筆刷需要快照（避免在迭代中讀到已修改的鄰居）
  const smoothSnapshot = tool === 'smooth' ? positions.slice() : null;
  
  for (let hi = 0; hi < hits.length; hi++) {
    const vi = hits[hi];
    const w = weights[hi];
    const idx = vi * 3;
    
    switch (tool) {
      case 'inflate': {
        // 沿法線方向推出（限制最大位移）
        const disp = strength * w;
        const clamped = Math.max(-maxDisp, Math.min(maxDisp, disp));
        positions[idx]     += normals[idx]     * clamped;
        positions[idx + 1] += normals[idx + 1] * clamped;
        positions[idx + 2] += normals[idx + 2] * clamped;
        break;
      }
      case 'smooth': {
        // 平均鄰居位置（從快照讀取，避免连锁变形）
        const neighbors = getNeighbors(vi);
        if (neighbors.length > 0) {
          let ax = 0, ay = 0, az = 0;
          for (const ni of neighbors) {
            ax += smoothSnapshot[ni * 3];
            ay += smoothSnapshot[ni * 3 + 1];
            az += smoothSnapshot[ni * 3 + 2];
          }
          ax /= neighbors.length;
          ay /= neighbors.length;
          az /= neighbors.length;
          
          // 限制平滑位移量（防止頂點聚到一起造成退化面）
          const sx = (ax - positions[idx])     * strength * w * 1.5;
          const sy = (ay - positions[idx + 1]) * strength * w * 1.5;
          const sz = (az - positions[idx + 2]) * strength * w * 1.5;
          const sLen = Math.sqrt(sx*sx + sy*sy + sz*sz);
          const sClamp = Math.min(1, maxDisp / Math.max(0.0001, sLen));
          // 平滑後確保頂點不會跟平均位置太近（保持最小間距）
          let nx = positions[idx] + sx * sClamp;
          let ny = positions[idx + 1] + sy * sClamp;
          let nz = positions[idx + 2] + sz * sClamp;
          const ddx = nx - ax, ddy = ny - ay, ddz = nz - az;
          const dd = Math.sqrt(ddx*ddx + ddy*ddy + ddz*ddz);
          const minSep = 0.005;
          if (dd < minSep && dd > 0.00001) {
            const push = (minSep - dd) * 0.5;
            nx += (ddx / dd) * push;
            ny += (ddy / dd) * push;
            nz += (ddz / dd) * push;
          }
          positions[idx]     = nx;
          positions[idx + 1] = ny;
          positions[idx + 2] = nz;
        }
        break;
      }
      case 'crease': {
        // 沿法線方向壓入（切割效果，限制最大位移）
        const disp = strength * w * 1.5;
        const clamped = Math.max(-maxDisp, Math.min(maxDisp, disp));
        positions[idx]     -= normals[idx]     * clamped;
        positions[idx + 1] -= normals[idx + 1] * clamped;
        positions[idx + 2] -= normals[idx + 2] * clamped;
        break;
      }
      case 'grab': {
        // 向 intersect point 拉近（限制最大位移）
        const dx = intersectPoint.x - positions[idx];
        const dy = intersectPoint.y - positions[idx + 1];
        const dz = intersectPoint.z - positions[idx + 2];
        const gDisp = strength * w * 0.5;
        const gClamp = Math.max(-maxDisp, Math.min(maxDisp, gDisp));
        positions[idx]     += dx * gClamp;
        positions[idx + 1] += dy * gClamp;
        positions[idx + 2] += dz * gClamp;
        break;
      }
      case 'flatten': {
        // 投影到 intersect point 的法線平面（限制最大位移）
        const dot = (positions[idx] - intersectPoint.x) * normals[idx] +
                    (positions[idx + 1] - intersectPoint.y) * normals[idx + 1] +
                    (positions[idx + 2] - intersectPoint.z) * normals[idx + 2];
        const fDisp = dot * strength * w * 2;
        const fClamp = Math.max(-maxDisp, Math.min(maxDisp, fDisp));
        positions[idx]     -= normals[idx]     * fClamp;
        positions[idx + 1] -= normals[idx + 1] * fClamp;
        positions[idx + 2] -= normals[idx + 2] * fClamp;
        break;
      }
    }
    
    // 軸對稱雕刻
    if (state.mirror.x) {
      const mirrorIdx = findMirrorVertex(vi, 'x');
      if (mirrorIdx >= 0) {
        const mIdx = mirrorIdx * 3;
        switch (tool) {
          case 'inflate': {
            // 鏡像整形：X 分量反向，Y/Z 同向
            const md = strength * w;
            const mc = Math.max(-maxDisp, Math.min(maxDisp, md));
            positions[mIdx]     -= normals[mIdx]     * mc;
            positions[mIdx + 1] += normals[mIdx + 1] * mc;
            positions[mIdx + 2] += normals[mIdx + 2] * mc;
            break;
          }
          case 'smooth': {
            const neighbors = getNeighbors(mirrorIdx);
            if (neighbors.length > 0) {
              let ax = 0, ay = 0, az = 0;
              for (const ni of neighbors) {
                ax += smoothSnapshot[ni * 3];
                ay += smoothSnapshot[ni * 3 + 1];
                az += smoothSnapshot[ni * 3 + 2];
              }
              ax /= neighbors.length;
              ay /= neighbors.length;
              az /= neighbors.length;
              const mx = (ax - positions[mIdx])     * strength * w * 1.5;
              const my = (ay - positions[mIdx + 1]) * strength * w * 1.5;
              const mz = (az - positions[mIdx + 2]) * strength * w * 1.5;
              const mLen = Math.sqrt(mx*mx + my*my + mz*mz);
              const mClamp = Math.min(1, maxDisp / Math.max(0.0001, mLen));
              positions[mIdx]     += mx * mClamp;
              positions[mIdx + 1] += my * mClamp;
              positions[mIdx + 2] += mz * mClamp;
            }
            break;
          }
          default: {
            // 鏡像其他筆刷：反向位移
            const mdx = (positions[idx] - positions[mIdx]) * strength * w * 0.5;
            const mdy = (positions[idx + 1] - positions[mIdx + 1]) * strength * w * 0.5;
            const mdz = (positions[idx + 2] - positions[mIdx + 2]) * strength * w * 0.5;
            const mLen = Math.sqrt(mdx*mdx + mdy*mdy + mdz*mdz);
            const mClamp = Math.min(1, maxDisp / Math.max(0.0001, mLen));
            positions[mIdx]     -= mdx * mClamp;
            positions[mIdx + 1] -= mdy * mClamp;
            positions[mIdx + 2] -= mdz * mClamp;
          }
        }
      }
    }
    if (state.mirror.y) {
      const mirrorIdx = findMirrorVertex(vi, 'y');
      if (mirrorIdx >= 0) {
        const mIdx = mirrorIdx * 3;
        const ydx = (positions[idx] - positions[mIdx]) * strength * w * 0.3;
        const ydy = (positions[idx + 1] - positions[mIdx + 1]) * strength * w * 0.3;
        const ydz = (positions[idx + 2] - positions[mIdx + 2]) * strength * w * 0.3;
        const yLen = Math.sqrt(ydx*ydx + ydy*ydy + ydz*ydz);
        const yClamp = Math.min(1, maxDisp / Math.max(0.0001, yLen));
        positions[mIdx]     += ydx * yClamp;
        positions[mIdx + 1] -= ydy * yClamp;
        positions[mIdx + 2] += ydz * yClamp;
      }
    }
    if (state.mirror.z) {
      const mirrorIdx = findMirrorVertex(vi, 'z');
      if (mirrorIdx >= 0) {
        const mIdx = mirrorIdx * 3;
        const zdx = (positions[idx] - positions[mIdx]) * strength * w * 0.3;
        const zdy = (positions[idx + 1] - positions[mIdx + 1]) * strength * w * 0.3;
        const zdz = (positions[idx + 2] - positions[mIdx + 2]) * strength * w * 0.3;
        const zLen = Math.sqrt(zdx*zdx + zdy*zdy + zdz*zdz);
        const zClamp = Math.min(1, maxDisp / Math.max(0.0001, zLen));
        positions[mIdx]     += zdx * zClamp;
        positions[mIdx + 1] += zdy * zClamp;
        positions[mIdx + 2] -= zdz * zClamp;
      }
    }
  }
  
  pos.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
  clampGeometry();
  
  // 同步 wireframe
  if (mesh._wireMesh) {
    mesh._wireMesh.geometry.attributes.position.array.set(positions);
    mesh._wireMesh.geometry.attributes.position.needsUpdate = true;
    mesh._wireMesh.geometry.computeVertexNormals();
  }
  // 內部核心同步外殼幾何（縮小版，保持實心感）
  if (mesh._innerMesh) {
    mesh._innerMesh.geometry.attributes.position.array.set(positions);
    mesh._innerMesh.geometry.attributes.position.needsUpdate = true;
    mesh._innerMesh.geometry.computeVertexNormals();
  }
  
  // 缺陷 Highlight：雕刻後更新顏色（被刮掉的區域變回正常色）
  if (mesh.geometry.attributes.color && currentModelName === 'ai_scan') {
    updateDefectColors();
  }
  
  state.strokeCount++;
  document.getElementById('stroke-count').textContent = state.strokeCount;
}

// ─── 鄰居查詢（拓扑邻接表，只需建一次）───
let neighborMap = null;

function buildNeighborMap() {
  const index = mesh.geometry.index;
  const map = new Map();
  
  if (index) {
    const idx = index.array;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i], b = idx[i + 1], c = idx[i + 2];
      addNeighbor(map, a, b);
      addNeighbor(map, a, c);
      addNeighbor(map, b, c);
    }
  }
  
  neighborMap = map;
}

function addNeighbor(map, a, b) {
  if (!map.has(a)) map.set(a, new Set());
  if (!map.has(b)) map.set(b, new Set());
  map.get(a).add(b);
  map.get(b).add(a);
}

function getNeighbors(vi) {
  if (!neighborMap) buildNeighborMap();
  const set = neighborMap?.get(vi);
  return set ? Array.from(set) : [];
}

// ─── 幾何健康檢查：防止頂點飛出 + 修復退化面 ───
function clampGeometry() {
  const pos = mesh.geometry.attributes.position;
  const arr = pos.array;
  const maxR = 1.8;  // 原始半徑 ~1.38，上限 1.8 防止飛出
  let needsUpdate = false;
  
  // 1. 頂點位置鉗制 + NaN 修復
  for (let i = 0; i < arr.length; i += 3) {
    const x = arr[i], y = arr[i+1], z = arr[i+2];
    const r2 = x*x + y*y + z*z;
    if (r2 > maxR * maxR) {
      const r = Math.sqrt(r2);
      const scale = maxR / r;
      arr[i] *= scale;
      arr[i+1] *= scale;
      arr[i+2] *= scale;
      needsUpdate = true;
    }
    if (isNaN(x) || isNaN(y) || isNaN(z)) {
      arr[i] = 0; arr[i+1] = 0; arr[i+2] = 0;
      needsUpdate = true;
    }
  }
  
  // 2. 退化三角形修復：相鄰頂點距離太近時推開
  const index = mesh.geometry.index;
  if (index) {
    const idx = index.array;
    const minDist2 = 0.0001; // 最小边长平方
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i] * 3, b = idx[i+1] * 3, c = idx[i+2] * 3;
      // 檢查每條邊
      const dx1 = arr[a] - arr[b], dy1 = arr[a+1] - arr[b+1], dz1 = arr[a+2] - arr[b+2];
      const d2_1 = dx1*dx1 + dy1*dy1 + dz1*dz1;
      if (d2_1 < minDist2) {
        // 退化邊：把 b 推離 a
        const push = 0.01;
        arr[b]   += (arr[b] - arr[a]) / Math.sqrt(d2_1 + 0.00001) * push;
        arr[b+1] += (arr[b+1] - arr[a+1]) / Math.sqrt(d2_1 + 0.00001) * push;
        arr[b+2] += (arr[b+2] - arr[a+2]) / Math.sqrt(d2_1 + 0.00001) * push;
        needsUpdate = true;
      }
      const dx2 = arr[b] - arr[c], dy2 = arr[b+1] - arr[c+1], dz2 = arr[b+2] - arr[c+2];
      const d2_2 = dx2*dx2 + dy2*dy2 + dz2*dz2;
      if (d2_2 < minDist2) {
        const push = 0.01;
        arr[c]   += (arr[c] - arr[b]) / Math.sqrt(d2_2 + 0.00001) * push;
        arr[c+1] += (arr[c+1] - arr[b+1]) / Math.sqrt(d2_2 + 0.00001) * push;
        arr[c+2] += (arr[c+2] - arr[b+2]) / Math.sqrt(d2_2 + 0.00001) * push;
        needsUpdate = true;
      }
    }
  }
  
  if (needsUpdate) {
    pos.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
  }
}

// ─── 對稱頂點查詢（快取映射表，避免 O(n) 掃描）───
let mirrorMap = null;

function buildMirrorMap() {
  const pos = mesh.geometry.attributes.position;
  const map = new Map();
  // 用空間哈希：把 (-x, y, z) 量化到格子裡
  const cellSize = 0.05;
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
    // 對稱點 (-px, py, pz) 所在的格子
    const key = `${Math.round(-px / cellSize)},${Math.round(py / cellSize)},${Math.round(pz / cellSize)}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(i);
  }
  mirrorMap = map;
}

function findMirrorVertex(vi, axis = 'x') {
  if (!mirrorMap) buildMirrorMap();
  const pos = mesh.geometry.attributes.position;
  const px = pos.getX(vi);
  const py = pos.getY(vi);
  const pz = pos.getZ(vi);
  
  // 根據軸決定對稱座標
  let mx, my, mz;
  if (axis === 'x') { mx = -px; my = py; mz = pz; }
  else if (axis === 'y') { mx = px; my = -py; mz = pz; }
  else { mx = px; my = py; mz = -pz; }
  
  // 在對應格子裡找最近頂點
  const cellSize = 0.05;
  const key = `${Math.round(mx / cellSize)},${Math.round(my / cellSize)},${Math.round(mz / cellSize)}`;
  const candidates = mirrorMap.get(key);
  if (!candidates) return -1;
  
  let bestIdx = -1;
  let bestDist = Infinity;
  for (const ci of candidates) {
    if (ci === vi) continue;
    const d = (pos.getX(ci) - mx) ** 2 + (pos.getY(ci) - my) ** 2 + (pos.getZ(ci) - mz) ** 2;
    if (d < bestDist && d < 0.01) {
      bestDist = d;
      bestIdx = ci;
    }
  }
  
  return bestIdx;
}

// ─── Undo ───
function pushUndo() {
  const pos = mesh.geometry.attributes.position;
  state.undoStack.push(pos.array.slice());
  state.redoStack = [];  // 新的 undo 清空 redo
  if (state.undoStack.length > state.maxUndo) {
    state.undoStack.shift();
  }
}

function undo() {
  if (state.undoStack.length === 0) return;
  const pos = mesh.geometry.attributes.position;
  state.redoStack.push(pos.array.slice());
  const snapshot = state.undoStack.pop();
  pos.array.set(snapshot);
  pos.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
  
  if (mesh._wireMesh) {
    mesh._wireMesh.geometry.attributes.position.array.set(snapshot);
    mesh._wireMesh.geometry.attributes.position.needsUpdate = true;
    mesh._wireMesh.geometry.computeVertexNormals();
  }
  
  neighborMap = null;
}

// ─── 工具選擇 ───
function selectTool(tool) {
  state.tool = tool;
  document.querySelectorAll('.tool-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tool === tool);
  });
  
  const descs = {
    inflate: '沿法線方向堆疊黏土，做出隆起和体积。Blender 的 Inflate 筆刷。',
    smooth: '柔化表面，消除尖銳边缘。Blender 的 Smooth 筆刷。',
    crease: '壓入表面，刻出线条和凹槽。Blender 的 Crease 筆刷。',
    grab: '抓取並拖曳頂點，拉出形状。Blender 的 Grab 筆刷。',
    flatten: '將頂點投影到筆刷平面，做出平坦表面。Blender 的 Flatten 筆刷。',
  };
  const tips = {
    inflate: '💡 搭配平滑筆刷修飾边缘',
    smooth: '💡 強度調高可以大幅改变形状',
    crease: '💡 低強度 + 小半徑 = 精細线条',
    grab: '💡 適合拉出耳朵、鼻子等突出物',
    flatten: '💡 搭配整形筆刷做出肌肉平面',
  };
  
  document.getElementById('tool-desc').textContent = descs[tool] || '';
  document.getElementById('tool-tip').textContent = tips[tool] || '';
}

function adjustRadius(delta) {
  state.radius = Math.max(0.1, Math.min(2.0, state.radius + delta));
  document.getElementById('brush-radius').value = state.radius;
  document.getElementById('radius-val').textContent = state.radius.toFixed(2);
  updateBrushIndicator();
}

function toggleMirror() {
  state.mirror.x = !state.mirror.x;
  const active = Object.entries(state.mirror).filter(([, v]) => v).map(([k]) => k.toUpperCase());
  const label = active.length ? active.join('+') : 'Off';
  document.getElementById('mirror-val').textContent = label;
}

// ─── 統計更新 ───
function updateStats() {
  const pos = mesh.geometry.attributes.position;
  const index = mesh.geometry.index;
  document.getElementById('vert-count').textContent = pos.count.toLocaleString();
  document.getElementById('face-count').textContent = index ? (index.count / 3).toLocaleString() : '—';
}

// ─── Blender 快捷鍵辅助函數 ───

let tooltipEl = null;
let tooltipTimer = null;

function showTooltip(text) {
  if (!tooltipEl) {
    tooltipEl = document.createElement('div');
    tooltipEl.id = 'shortcut-tooltip';
    tooltipEl.style.cssText = `
      position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%);
      background: rgba(20, 20, 40, 0.9); color: #4fc3f7; padding: 8px 18px;
      border-radius: 8px; font-size: 14px; font-weight: 600; z-index: 200;
      pointer-events: none; opacity: 0; transition: opacity 0.2s;
      border: 1px solid rgba(79, 195, 247, 0.3);
    `;
    document.body.appendChild(tooltipEl);
  }
  tooltipEl.textContent = text;
  tooltipEl.style.opacity = '1';
  clearTimeout(tooltipTimer);
  tooltipTimer = setTimeout(() => { tooltipEl.style.opacity = '0'; }, 1200);
}

function adjustStrength(delta) {
  state.strength = Math.max(0.005, Math.min(0.15, state.strength + delta));
  document.getElementById('brush-strength').value = state.strength;
  document.getElementById('strength-val').textContent = state.strength.toFixed(3);
}

function resetCamera() {
  camera.position.set(3, 2.5, 4);
  controls.target.set(0, 0.5, 0);
  controls.update();
}

function toggleWireframe() {
  state.wireframeVisible = !state.wireframeVisible;
  if (mesh._wireMesh) mesh._wireMesh.visible = state.wireframeVisible;
}

function toggleBrushIndicator() {
  state.brushVisible = !state.brushVisible;
  brushIndicator.visible = state.brushVisible && brushIndicator.visible;
}

function togglePanel(id) {
  const el = document.getElementById(id);
  if (el) {
    const isVisible = el.style.display !== 'none';
    el.style.display = isVisible ? 'none' : '';
  }
}

function toggleMirrorAxis(axis) {
  state.mirror[axis] = !state.mirror[axis];
  const active = Object.entries(state.mirror).filter(([, v]) => v).map(([k]) => k.toUpperCase());
  const label = active.length ? active.join('+') : 'Off';
  document.getElementById('mirror-val').textContent = label;
  showTooltip(`對稱: ${label}`);
}

function toggleAutoStroke() {
  state.autoStroke = !state.autoStroke;
  showTooltip(state.autoStroke ? '自動雕刻: 開' : '自動雕刻: 關');
}

function cycleModel(direction) {
  const modelNames = Object.keys(MODEL_DEFS);
  const currentIdx = modelNames.indexOf(currentModelName);
  let nextIdx = (currentIdx + direction) % modelNames.length;
  if (nextIdx < 0) nextIdx = modelNames.length - 1;
  switchModel(modelNames[nextIdx]);
}

// ─── 缺陷 Highlight 顏色更新 ───
function updateDefectColors() {
  const pos = mesh.geometry.attributes.position;
  const col = mesh.geometry.attributes.color;
  const baseColor = { r: 0.83, g: 0.58, b: 0.42 };
  const defectColor = { r: 1.0, g: 0.25, b: 0.2 };
  const warnColor = { r: 1.0, g: 0.6, b: 0.1 };
  
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    
    let defectLevel = 0;
    const hornDist = Math.sqrt((x-0.25)**2 + (y-0.85)**2 + (z+0.3)**2);
    defectLevel = Math.max(defectLevel, Math.exp(-hornDist*hornDist/0.06));
    const cheekDist = Math.sqrt((x+0.6)**2 + (y-0.05)**2 + (z-0.2)**2);
    defectLevel = Math.max(defectLevel, Math.exp(-cheekDist*cheekDist/0.05));
    const chinDist = Math.sqrt((x-0.15)**2 + (y+0.7)**2 + (z-0.4)**2);
    defectLevel = Math.max(defectLevel, Math.exp(-chinDist*chinDist/0.04));
    const backDist = Math.sqrt(x*x + (y-0.3)**2 + (z+0.75)**2);
    defectLevel = Math.max(defectLevel, Math.exp(-backDist*backDist/0.07));
    const earDist = Math.sqrt((x-0.75)**2 + (y-0.1)**2 + z*z);
    defectLevel = Math.max(defectLevel, Math.exp(-earDist*earDist/0.035));
    const foreheadDist = Math.sqrt((x+0.1)**2 + (y-0.6)**2 + (z-0.6)**2);
    defectLevel = Math.max(defectLevel, Math.exp(-foreheadDist*foreheadDist/0.025));
    
    let cr, cg, cb;
    if (defectLevel > 0.5) {
      const t = (defectLevel - 0.5) / 0.5;
      cr = baseColor.r + (defectColor.r - baseColor.r) * t;
      cg = baseColor.g + (defectColor.g - baseColor.g) * t;
      cb = baseColor.b + (defectColor.b - baseColor.b) * t;
    } else if (defectLevel > 0.2) {
      const t = (defectLevel - 0.2) / 0.3;
      cr = baseColor.r + (warnColor.r - baseColor.r) * t;
      cg = baseColor.g + (warnColor.g - baseColor.g) * t;
      cb = baseColor.b + (warnColor.b - baseColor.b) * t;
    } else {
      cr = baseColor.r; cg = baseColor.g; cb = baseColor.b;
    }
    
    col.array[i*3] = cr;
    col.array[i*3+1] = cg;
    col.array[i*3+2] = cb;
  }
  col.needsUpdate = true;
}

function resetMesh() {
  if (!originalPositions) return;
  pushUndo();
  const pos = mesh.geometry.attributes.position;
  pos.array.set(originalPositions);
  pos.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
  if (mesh._wireMesh) {
    mesh._wireMesh.geometry.attributes.position.array.set(originalPositions);
    mesh._wireMesh.geometry.attributes.position.needsUpdate = true;
    mesh._wireMesh.geometry.computeVertexNormals();
  }
  neighborMap = null;
  state.redoStack = [];
}

function redo() {
  if (state.redoStack.length === 0) return;
  // Push current state to undo first
  const pos = mesh.geometry.attributes.position;
  state.undoStack.push(pos.array.slice());
  const snapshot = state.redoStack.pop();
  pos.array.set(snapshot);
  pos.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
  if (mesh._wireMesh) {
    mesh._wireMesh.geometry.attributes.position.array.set(snapshot);
    mesh._wireMesh.geometry.attributes.position.needsUpdate = true;
    mesh._wireMesh.geometry.computeVertexNormals();
  }
  neighborMap = null;
}


// ─── 示範步驟系統 ───

const TUTORIAL_STEPS = {
  sphere: [
    { title: '基本形體', desc: '用整形筆刷（半徑大、強度低）把球體上下堆高，做出頭骨的橢圓比例。', tool: 'inflate', radius: 0.8, strength: 0.06, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        if (y > 0.3) pos.setY(i, y * 1.12);
        if (y < -0.6) pos.setY(i, y * 0.9);
      }
    }},
    { title: '眉弓與額頭', desc: '切到整形筆刷，半徑調小，在前額兩側堆出眉弓的隆起。', tool: 'inflate', radius: 0.4, strength: 0.08, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (z > 0.4 && y > 0.15 && y < 0.45 && Math.abs(x) > 0.15 && Math.abs(x) < 0.5) {
          z += 0.12;
        }
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '鼻樑', desc: '用整形筆刷沿中線堆出鼻樑，鼻尖最突出。', tool: 'inflate', radius: 0.3, strength: 0.1, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (z > 0.5 && Math.abs(x) < 0.2 && y > -0.15 && y < 0.35) {
          z += 0.2 * (1 - Math.abs(x) / 0.2);
        }
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '下巴與下頷', desc: '用整形筆刷堆出下巴，再用切割筆刷刻出下頷線。', tool: 'inflate', radius: 0.4, strength: 0.08, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (z > 0.3 && Math.abs(x) < 0.35 && y < -0.5) {
          z += 0.15 * ((-y - 0.5) / 0.4);
        }
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '平滑修飾', desc: '切到平滑筆刷，柔化所有過渡面，讓形體更自然。', tool: 'smooth', radius: 0.6, strength: 0.05, apply(pos) {
      // 簡單平滑： neighbors average
      const n = pos.count;
      const tmp = new Float32Array(pos.array.length);
      tmp.set(pos.array);
      for (let i = 0; i < n; i++) {
        const idx = i * 3;
        let ax = 0, ay = 0, az = 0, cnt = 0;
        for (const ni of getNeighbors(i)) {
          ax += tmp[ni*3]; ay += tmp[ni*3+1]; az += tmp[ni*3+2]; cnt++;
        }
        if (cnt > 0) {
          pos.array[idx] += (ax/cnt - tmp[idx]) * 0.3;
          pos.array[idx+1] += (ay/cnt - tmp[idx+1]) * 0.3;
          pos.array[idx+2] += (az/cnt - tmp[idx+2]) * 0.3;
        }
      }
      pos.needsUpdate = true;
    }},
  ],
  head: [
    { title: '顱骨比例', desc: '用整形筆刷把頭部修成卵形：額頭飽滿、後腦圓潤、下巴收窄。', tool: 'inflate', radius: 0.7, strength: 0.05, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const yN = y;
        if (yN > 0.5) { x *= 0.95; z *= 0.95; }  // 頂部略窄
        if (yN < -0.4) { x *= 0.85; z *= 0.8; }   // 下巴收窄
        if (z < -0.5) z *= 1.12;                    // 後腦勺
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '三庭線', desc: '確認額頭→眉→鼻→下巴三等分。用整形筆刷在正確高度堆形。', tool: 'inflate', radius: 0.35, strength: 0.07, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        // 額頭飽滿
        if (z > 0.4 && y > 0.3 && y < 0.7) z += 0.06;
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '眉弓 + 眼窝', desc: '整形筆刷堆眉弓，再微調眼窝凹陷。五眼比例：臉寬 = 5 隻眼。', tool: 'inflate', radius: 0.3, strength: 0.08, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (z > 0.4 && y > 0.1 && y < 0.4 && Math.abs(x) > 0.1 && Math.abs(x) < 0.5) z += 0.15;
        if (z > 0.45 && Math.abs(x) > 0.15 && Math.abs(x) < 0.45 && y > 0.2 && y < 0.42) z -= 0.08;
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '鼻樑 + 嘴', desc: '鼻樑從眉間堆到鼻尖。嘴部微凹，注意人中位置。', tool: 'inflate', radius: 0.25, strength: 0.09, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (z > 0.4 && Math.abs(x) < 0.22 && y > -0.2 && y < 0.3) z += 0.25 * (1 - Math.abs(x)/0.22);
        if (z > 0.4 && Math.abs(x) < 0.35 && y > -0.45 && y < -0.15) z -= 0.06;
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '下巴 + 顴骨', desc: '下巴向前堆，顴骨兩側外扩，刻出下頷角。', tool: 'inflate', radius: 0.35, strength: 0.08, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (z > 0.3 && Math.abs(x) < 0.35 && y < -0.5) z += 0.18 * ((-y-0.5)/0.4);
        if (Math.abs(x) > 0.45 && y > -0.15 && y < 0.25 && z > 0.1) x += Math.sign(x) * 0.12;
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '平滑收尾', desc: '平滑筆刷柔化所有線條，檢查三庭五眼是否對稱。', tool: 'smooth', radius: 0.5, strength: 0.04, apply(pos) {
      const n = pos.count;
      const tmp = new Float32Array(pos.array.length);
      tmp.set(pos.array);
      for (let i = 0; i < n; i++) {
        const idx = i * 3;
        let ax = 0, ay = 0, az = 0, cnt = 0;
        for (const ni of getNeighbors(i)) {
          ax += tmp[ni*3]; ay += tmp[ni*3+1]; az += tmp[ni*3+2]; cnt++;
        }
        if (cnt > 0) {
          pos.array[idx] += (ax/cnt - tmp[idx]) * 0.25;
          pos.array[idx+1] += (ay/cnt - tmp[idx+1]) * 0.25;
          pos.array[idx+2] += (az/cnt - tmp[idx+2]) * 0.25;
        }
      }
      pos.needsUpdate = true;
    }},
  ],
  torso: [
    { title: '胸廓基本形', desc: '整形筆刷堆出胸腔的桶狀形體，注意深度小於寬度。', tool: 'inflate', radius: 0.7, strength: 0.05, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const yN = (y + 1) / 2;
        if (yN > 0.5 && yN < 0.85) { x *= 1.1; z *= 0.9; }
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '胸大肌', desc: '前側兩塊胸肌，用整形筆刷堆出隆起，中間胸骨溝微凹。', tool: 'inflate', radius: 0.4, strength: 0.07, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const yN = (y + 1) / 2;
        if (z > 0.3 && yN > 0.55 && yN < 0.8 && Math.abs(x) > 0.1) z += 0.12;
        if (z > 0.3 && Math.abs(x) < 0.1 && yN > 0.55 && yN < 0.8) z -= 0.04;
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '腹肌塊', desc: '腹直肌六塊：三對橫向隆起，中間白線凹陷。', tool: 'inflate', radius: 0.25, strength: 0.06, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const yN = (y + 1) / 2;
        if (z > 0.35 && yN > 0.25 && yN < 0.55 && Math.abs(x) < 0.3) {
          const row = Math.floor((yN - 0.25) / 0.075);
          if (row % 2 === 0) z += 0.03;
          if (Math.abs(x) < 0.08) z -= 0.03;
        }
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '腰線 + 人魚線', desc: '腰側內收，下腹兩侧刻出人魚線。', tool: 'crease', radius: 0.3, strength: 0.05, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const yN = (y + 1) / 2;
        if (yN > 0.3 && yN < 0.5 && Math.abs(x) > 0.4) x *= 0.92;
        if (z > 0.3 && yN > 0.2 && yN < 0.35 && Math.abs(x) > 0.15 && Math.abs(x) < 0.4) z += 0.04;
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '背部肌肉', desc: '背肌隆起，脊柱溝凹陷。切換到平滑筆刷收尾。', tool: 'smooth', radius: 0.5, strength: 0.04, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const yN = (y + 1) / 2;
        if (z < -0.3 && yN > 0.5 && yN < 0.85) z -= 0.08;
        if (z < -0.3 && Math.abs(x) < 0.1 && yN > 0.3) z += 0.04;
        pos.setXYZ(i, x, y, z);
      }
    }},
  ],
  arm: [
    { title: '手臂比例', desc: '確認上臂/前臂/手的比例：上臂 ≈ 前臂 ≈ 手長。', tool: 'inflate', radius: 0.6, strength: 0.04, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        const t = (y / 2.2 + 1) / 2;
        if (t < 0.15) { // 肩膀端加粗
          const x = pos.getX(i), z = pos.getZ(i);
          const f = 1 + (0.15 - t) * 2;
          pos.setXYZ(i, x * f, y, z * f);
        }
      }
    }},
    { title: '二頭肌', desc: '前側（z>0）堆出二頭肌峰值，收缩時最明顯。', tool: 'inflate', radius: 0.35, strength: 0.08, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const t = (y / 2.2 + 1) / 2;
        if (z > 0 && t > 0.25 && t < 0.55) z += 0.12 * Math.sin((t-0.25)/0.3*Math.PI);
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '三頭肌', desc: '後側（z<0）堆出三頭肌，U 形輪廓。', tool: 'inflate', radius: 0.35, strength: 0.07, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const t = (y / 2.2 + 1) / 2;
        if (z < 0 && t > 0.3 && t < 0.6) z -= 0.1 * Math.sin((t-0.3)/0.3*Math.PI);
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '肘部 + 前臂', desc: '肘部鷹嘴突，前臂橈側/尺側肌群隆起。', tool: 'inflate', radius: 0.3, strength: 0.06, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const t = (y / 2.2 + 1) / 2;
        if (z < -0.1 && t > 0.55 && t < 0.68) z -= 0.06;
        if (t > 0.65 && t < 0.9 && Math.abs(x) < 0.3) z += 0.05;
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '腕部收尾', desc: '手腕收窄過渡，平滑筆刷柔化所有肌肉边界。', tool: 'smooth', radius: 0.4, strength: 0.04, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const t = (y / 2.2 + 1) / 2;
        if (t > 0.85) { const f = 1 - (t - 0.85) * 1.5; x *= f; z *= f; }
        pos.setXYZ(i, x, y, z);
      }
    }},
  ],
  hand: [
    { title: '手掌基本形', desc: '壓扁成手掌，確認掌骨比例。拇指球和小指球微隆。', tool: 'flatten', radius: 0.5, strength: 0.05, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (x < -0.2 && y < -0.1 && y > -0.5) z += 0.05;
        if (x > 0.2 && y < -0.1 && y > -0.4) z += 0.03;
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '手指分界', desc: '用切割筆刷在指根刻出分界線，注意中指最長。', tool: 'crease', radius: 0.2, strength: 0.06, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (y > 0.2 && Math.abs(x) < 0.05) z -= 0.03;
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '指关节', desc: '每个手指兩個关节突起，近端指间关节最明顯。', tool: 'inflate', radius: 0.15, strength: 0.05, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (y > 0.2) z += 0.025 * Math.sin((y - 0.2) * 8);
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '拇指位置', desc: '拇指從掌心側面伸出，根部粗細過渡自然。', tool: 'grab', radius: 0.3, strength: 0.06, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (x < -0.3 && y > -0.3 && y < 0.2) { x -= 0.08; z += 0.04; }
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '掌心微凹', desc: '掌心中央微微凹陷，形成握持空間。平滑收尾。', tool: 'smooth', radius: 0.4, strength: 0.04, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (Math.abs(x) < 0.25 && y > -0.3 && y < 0.2 && z > 0) z -= 0.025;
        pos.setXYZ(i, x, y, z);
      }
    }},
  ],
  cube: [
    { title: '壓平六面', desc: '用壓平筆刷把六個面壓平整，確認硬表面基準。', tool: 'flatten', radius: 0.8, strength: 0.06, apply(pos) {
      //  already flat, just confirm
    }},
    { title: '邊緣倒角', desc: '整形筆刷沿邊緣堆出微小倒角，避免銳利边。', tool: 'inflate', radius: 0.2, strength: 0.04, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
        const edge = Math.max(0, ax-0.7)/0.2 + Math.max(0, ay-0.7)/0.2 + Math.max(0, az-0.7)/0.2;
        if (edge > 0) { const f = 1 - Math.min(1,edge)*0.06; x*=f; y*=f; z*=f; }
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '面板微凹', desc: '每個面中央微凹，做出面板鑲嵌感。', tool: 'crease', radius: 0.4, strength: 0.03, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const fd = Math.min(Math.abs(Math.abs(x)-0.9), Math.abs(Math.abs(y)-0.9), Math.abs(Math.abs(z)-0.9));
        if (fd < 0.15) {
          const p = 0.02 * (1 - fd/0.15);
          if (Math.abs(x) >= Math.abs(y) && Math.abs(x) >= Math.abs(z)) x -= Math.sign(x)*p;
          else if (Math.abs(y) >= Math.abs(z)) y -= Math.sign(y)*p;
          else z -= Math.sign(z)*p;
        }
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '平滑檢查', desc: '平滑筆刷確認所有過渡自然，硬表面保持直線。', tool: 'smooth', radius: 0.5, strength: 0.03, apply(pos) {} },
  ],
  cylinder: [
    { title: '確認圓周', desc: '用 X 軸對稱檢查圓周是否一致，平滑筆刷修補不規則處。', tool: 'smooth', radius: 0.5, strength: 0.04, apply(pos) {} },
    { title: '浮雕條紋', desc: '整形筆刷沿垂直方向堆出裝飾條紋，注意間距均勻。', tool: 'inflate', radius: 0.2, strength: 0.05, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const r = Math.sqrt(x*x + z*z);
        if (r > 0.01) {
          const angle = Math.atan2(z, x);
          const stripe = Math.sin(angle * 8) * 0.035;
          const f = 1 + stripe;
          x *= f; z *= f;
        }
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '頂部收口', desc: '頂面邊緣用平滑筆刷收圓，底部同樣處理。', tool: 'smooth', radius: 0.3, strength: 0.05, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (y > 1.0) { const t = (y-1.0)/0.2; const f = 1 - t*t*0.12; x*=f; z*=f; }
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '整體平滑', desc: '大筆刷平滑整體，確認對稱和條紋均勻。', tool: 'smooth', radius: 0.7, strength: 0.03, apply(pos) {} },
  ],
  torus: [
    { title: '確認環形', desc: '檢查內外圈過渡是否平滑，截面是否圓潤。', tool: 'smooth', radius: 0.4, strength: 0.04, apply(pos) {} },
    { title: '外圈堆高', desc: '整形筆刷在外圈堆出体积，做出肌肉感或裝飾隆起。', tool: 'inflate', radius: 0.3, strength: 0.06, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const mainR = Math.sqrt(x*x + z*z);
        const tubeR = Math.sqrt((mainR-1.0)**2 + y*y);
        if (tubeR > 0.01 && (mainR - 1.0) / tubeR > 0.3) {
          const bump = 0.05;
          x += (x/mainR)*bump; z += (z/mainR)*bump;
        }
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '內圈刻槽', desc: '切割筆刷在內圈刻出凹槽，增加細節。', tool: 'crease', radius: 0.2, strength: 0.05, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const mainR = Math.sqrt(x*x + z*z);
        const tubeR = Math.sqrt((mainR-1.0)**2 + y*y);
        if (tubeR > 0.01 && (mainR - 1.0) / tubeR < -0.3) {
          const groove = -0.04;
          x += (x/mainR)*groove; z += (z/mainR)*groove;
        }
        pos.setXYZ(i, x, y, z);
      }
    }},
    { title: '頂部紋理', desc: '頂面加裝飾紋理，平滑筆刷收尾。', tool: 'smooth', radius: 0.4, strength: 0.03, apply(pos) {
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (y > 0.2) {
          const mainR = Math.sqrt(x*x + z*z);
          y += Math.sin(mainR * 12) * 0.012;
        }
        pos.setXYZ(i, x, y, z);
      }
    }},
  ],
};

// Tutorial state
let tutModel = 'sphere';
let tutStep = 0;
let tutPlaying = false;
let tutPlayTimer = null;
let tutCollapsed = true;
let tutBasePositions = null;  // 每步之前的快照

function getToolIcon(tool) {
  const icons = { inflate: '⬆ 整形', smooth: '〰 平滑', crease: '✂ 切割', grab: '✋ 抓取', flatten: '⏹ 壓平' };
  return icons[tool] || tool;
}

function updateTutorialUI() {
  const steps = TUTORIAL_STEPS[tutModel] || TUTORIAL_STEPS.sphere;
  const step = steps[tutStep];
  if (!step) return;
  
  // Progress dots
  const progEl = document.getElementById('tut-progress');
  progEl.innerHTML = steps.map((_, i) => 
    `<div class="tut-dot ${i < tutStep ? 'done' : i === tutStep ? 'current' : ''}" data-step="${i}"></div>`
  ).join('');
  progEl.querySelectorAll('.tut-dot').forEach(dot => {
    dot.addEventListener('click', () => goToStep(parseInt(dot.dataset.step)));
  });
  
  // Step info
  document.getElementById('tut-step-num').textContent = `步驟 ${tutStep + 1} / ${steps.length}`;
  document.getElementById('tut-step-title').textContent = step.title;
  document.getElementById('tut-step-desc').textContent = step.desc;
  document.getElementById('tut-step-tool').textContent = getToolIcon(step.tool);
  
  // Button states
  document.getElementById('tut-prev').disabled = tutStep === 0;
  document.getElementById('tut-next').disabled = tutStep >= steps.length - 1;
  document.getElementById('tut-play').textContent = tutPlaying ? '⏸ 暫停' : '▶ 播放';
}

function applyTutorialStep(stepIdx) {
  const steps = TUTORIAL_STEPS[tutModel] || TUTORIAL_STEPS.sphere;
  if (stepIdx < 0 || stepIdx >= steps.length) return;
  
  const step = steps[stepIdx];
  const pos = mesh.geometry.attributes.position;
  
  // 儲存當前狀態（給 undo 用）
  pushUndo();
  
  // 設定筆刷參數
  state.tool = step.tool;
  if (step.radius) state.radius = step.radius;
  if (step.strength) state.strength = step.strength;
  selectTool(step.tool);
  document.getElementById('brush-radius').value = state.radius;
  document.getElementById('radius-val').textContent = state.radius.toFixed(2);
  document.getElementById('brush-strength').value = state.strength;
  document.getElementById('strength-val').textContent = state.strength.toFixed(2);
  
  // 套用變形
  step.apply(pos);
  pos.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
  
  if (mesh._wireMesh) {
    mesh._wireMesh.geometry.attributes.position.array.set(pos.array);
    mesh._wireMesh.geometry.attributes.position.needsUpdate = true;
    mesh._wireMesh.geometry.computeVertexNormals();
  }
  
  neighborMap = null;
  state.strokeCount++;
  document.getElementById('stroke-count').textContent = state.strokeCount;
  
  tutStep = stepIdx;
  updateTutorialUI();
}

function goToStep(idx) {
  const steps = TUTORIAL_STEPS[tutModel] || TUTORIAL_STEPS.sphere;
  if (idx < 0 || idx >= steps.length) return;
  
  // 如果往前跳，需要重置再重播
  if (idx < tutStep) {
    resetMesh();
    tutStep = 0;
    // 重播到 idx
    for (let i = 0; i <= idx; i++) {
      applyTutorialStep(i);
    }
  } else if (idx > tutStep) {
    applyTutorialStep(idx);
  }
  updateTutorialUI();
}

function tutorialNext() {
  const steps = TUTORIAL_STEPS[tutModel] || TUTORIAL_STEPS.sphere;
  if (tutStep < steps.length - 1) {
    applyTutorialStep(tutStep + 1);
  }
}

function tutorialPrev() {
  if (tutStep > 0) {
    goToStep(tutStep - 1);
  }
}

function tutorialPlay() {
  if (tutPlaying) {
    tutPlaying = false;
    clearTimeout(tutPlayTimer);
    updateTutorialUI();
    return;
  }
  
  tutPlaying = true;
  updateTutorialUI();
  
  const steps = TUTORIAL_STEPS[tutModel] || TUTORIAL_STEPS.sphere;
  
  function playNext() {
    if (!tutPlaying) return;
    if (tutStep < steps.length - 1) {
      tutorialNext();
      tutPlayTimer = setTimeout(playNext, 1500);
    } else {
      tutPlaying = false;
      updateTutorialUI();
      showTooltip('示範完成！試自己雕看看');
    }
  }
  
  // 如果已經在最後一步，先重置
  if (tutStep >= steps.length - 1) {
    resetMesh();
    tutStep = 0;
  }
  
  tutPlayTimer = setTimeout(playNext, 800);
}

function tutorialReset() {
  tutPlaying = false;
  clearTimeout(tutPlayTimer);
  resetMesh();
  tutStep = 0;
  updateTutorialUI();
  showTooltip('步驟已重設');
}

function toggleTutorialPanel() {
  const panel = document.getElementById('tutorial-panel');
  tutCollapsed = !tutCollapsed;
  panel.classList.toggle('collapsed', tutCollapsed);
}

function updateTutorialForModel(modelName) {
  tutModel = modelName;
  tutStep = 0;
  tutPlaying = false;
  clearTimeout(tutPlayTimer);
  updateTutorialUI();
}

let controlsRefVisible = false;

function toggleControlsRef() {
  const panel = document.getElementById('controls-ref');
  controlsRefVisible = !controlsRefVisible;
  panel.classList.toggle('visible', controlsRefVisible);
}

let shortcutHelpEl = null;

function toggleShortcutHelp() {
  if (shortcutHelpEl) {
    shortcutHelpEl.remove();
    shortcutHelpEl = null;
    return;
  }
  shortcutHelpEl = document.createElement('div');
  shortcutHelpEl.id = 'shortcut-help';
  shortcutHelpEl.style.cssText = `
    position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%);
    background: rgba(15, 15, 35, 0.95); color: #e0e0e0; padding: 20px 28px;
    border-radius: 12px; font-size: 13px; z-index: 300;
    border: 1px solid rgba(79, 195, 247, 0.3); max-width: 420px;
    backdrop-filter: blur(12px); line-height: 1.8;
  `;
  const shortcuts = [
    ['🖱 左鍵拖曳', '雕刻筆刷'],
    ['Shift+左鍵', '直線筆刷（從起點拉直線）'],
    ['Ctrl+左鍵', '反轉筆刷效果'],
    ['🖱 中鍵拖曳', '環繞旋轉（Orbit）'],
    ['Shift+中鍵', '平移（Pan）'],
    ['🖱 右鍵拖曳', '旋轉視角'],
    ['🖱 滾輪', '縮放（Zoom）'],
    ['Shift+滾輪', '筆刷強度'],
    ['Alt+滾輪', '筆刷大小'],
    ['1-5', '切換工具（整形/平滑/切割/抓取/壓平）'],
    ['[ / ]', '筆刷大小 -/+'],
    ['Shift+R', '筆刷大小 +'],
    ['Shift+F', '筆刷強度 +'],
    ['Shift+C', '重設視角'],
    ['X / Y / Z', '軸對稱切換'],
    ['F', '線框顯示/隱藏'],
    ['H', '筆刷指示器開關'],
    ['A', '重置模型'],
    ['M / Shift+M', '切換雕刻模型'],
    ['Ctrl+Z', 'Undo'],
    ['Ctrl+Y', 'Redo'],
    ['N', '統計面板'],
    ['T', '工具列'],
    ['.', '筆刷設定面板'],
    ['?', '顯示/隱藏此說明'],
  ];
  shortcutHelpEl.innerHTML = '<div style="color:#4fc3f7;font-size:15px;font-weight:600;margin-bottom:12px">⌨ Blender 快捷鍵</div>' +
    shortcuts.map(([key, desc]) => 
      `<div style="display:flex;justify-content:space-between;gap:20px">` +
      `<span style="color:#4fc3f7;min-width:80px">${key}</span>` +
      `<span style="color:#999">${desc}</span></div>`
    ).join('') +
    '<div style="color:#666;font-size:11px;margin-top:12px;text-align:center">按 ? 關閉</div>';
  document.body.appendChild(shortcutHelpEl);
}

// ─── 渲染迴圈 ───
function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
  renderRefPreview();
}

// ─── 啟動 ───
init();