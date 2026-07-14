module.exports = {
  apps: [
    {
      name: 'cuantum-backend',
      cwd: '/home/admin/repos/cuantum/cuantum-backend',
      script: 'src/index.js',
      max_size: '10M',
      retain:3,
      node_args: '--max-old-space-size=2048',
      env: {
        NODE_ENV: 'production',
        RUNNER_PAUSED: 'false',
      },
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      max_memory_restart: '1G',
    },
    {
      name: 'cuantum-frontend',
      cwd: '/home/admin/repos/cuantum/cuantum-frontend',
      script: 'node_modules/.bin/next',
      max_size:'10M',
      retain:3,
      args: 'start -p 3001',
      env: {
        NODE_ENV: 'production',
        PORT: '3001',
      },
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      max_memory_restart: '512M',
    },
    {
      name: 'cuantum-watcher',
      cwd: '/home/admin/repos/cuantum/cuantum-backend',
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
