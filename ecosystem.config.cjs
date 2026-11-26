module.exports = {
  apps: [
    {
      name: 'cuantum-backend',
      cwd: '/home/deploy/repos/cuantum/cuantum-backend',
      script: 'src/index.js',
      max_size: '10M',
      retain:3,
      node_args: '--max-old-space-size=2048',
      env: {
        NODE_ENV: 'production',
        RUNNER_PAUSED: 'false',
        JWT_SECRET: '01f6b7...bdb8',
      },
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      max_memory_restart: '1G',
    },
    {
      name: 'cuantum-watcher',
      cwd: '/home/deploy/repos/cuantum/cuantum-backend',
      script: 'src/watcher.js',
      max_size:'10M',
      retain:3,
      node_args: '--max-old-space-size=512',
      env: {
        NODE_ENV: 'production',
      },
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      max_memory_restart: '512M',
    },
  ],
};
