module.exports = {
  apps: [
    {
      name: 'stockanalysis',
      script: 'server.js',
      cwd: __dirname,
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      max_memory_restart: '400M',
      env: {
        NODE_ENV: 'production',
        TZ: 'Asia/Shanghai',
        PORT: 3240,
        DATA_MODE: 'auto',
        DATA_DIR: './data',
      },
      // 日志按天滚动由 pm2-logrotate 负责
      out_file: './data/logs/out.log',
      error_file: './data/logs/error.log',
      merge_logs: true,
      time: true,
    },
  ],
};
