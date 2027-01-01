/*
 * 按需脚本加载器：
 * - vendor/echarts.min.js（约 1 MB）：首次渲染图表前注入；
 * - samples/sample-files.js（约 1 MB）：仅点击「载入演示文件」或预览环境需要回退时注入。
 * 注入后脚本按顺序执行完毕，回调才继续，保证依赖就绪。
 */
(function (root) {
  'use strict';

  var loadedScripts = {};

  function loadScriptOnce(src, onDone, onError) {
    if (loadedScripts[src] === 'done') {
      onDone();
      return;
    }
    if (loadedScripts[src] === 'loading') {
      loadedScripts[src].push(function (err) {
        if (err) { onError(err); } else { onDone(); }
      });
      return;
    }
    loadedScripts[src] = [];
    var script = document.createElement('script');
    script.src = src;
    script.async = false;
    script.onload = function () {
      var queue = loadedScripts[src];
      loadedScripts[src] = 'done';
      // 脱离 script.onload 调用栈并等待渲染帧：个别库（如 ECharts 渐变对象）
      // 在脚本执行栈/首帧内被应用层立即构造时可能因内部初始化未完成而抛错。
      var notify = function () {
        queue.forEach(function (cb) { cb(null); });
        onDone();
      };
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(function () {
          requestAnimationFrame(notify);
        });
      } else {
        setTimeout(notify, 50);
      }
    };
    script.onerror = function () {
      var queue = loadedScripts[src];
      loadedScripts[src] = 'error';
      queue.forEach(function (cb) { cb(new Error('脚本加载失败：' + src)); });
      onError(new Error('脚本加载失败：' + src));
    };
    document.head.appendChild(script);
  }

  function loadEcharts(onDone, onError) {
    loadScriptOnce('vendor/echarts.min.js', onDone, onError);
  }

  function loadSampleFiles(onDone, onError) {
    loadScriptOnce('samples/sample-files.js', onDone, onError);
  }

  root.PVLazyLoader = {
    loadEcharts: loadEcharts,
    loadSampleFiles: loadSampleFiles,
    isEchartsReady: function () {
      return Boolean(root.echarts);
    }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
