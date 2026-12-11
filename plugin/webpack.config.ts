import { Configuration as WebpackConfiguration, DefinePlugin as DefinePlugin } from 'webpack';
import { Configuration as WebpackDevServerConfiguration } from 'webpack-dev-server';
import * as fs from 'fs';
import * as path from 'path';
import { ConsoleRemotePlugin } from '@openshift-console/dynamic-plugin-sdk-webpack';
import TsconfigPathsPlugin from 'tsconfig-paths-webpack-plugin';
import ForkTsCheckerWebpackPlugin from 'fork-ts-checker-webpack-plugin';
import MergeJsonWebpackPlugin from 'merge-jsons-webpack-plugin';
import NodePolyfillPlugin from 'node-polyfill-webpack-plugin';
import TerserPlugin from 'terser-webpack-plugin';

import pluginMetadata from './plugin-metadata';
import extensions from './console-extensions';

const discoverLocales = (): string[] =>
  fs
    .readdirSync(path.resolve(__dirname, 'src/kiali/locales'), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();

interface Configuration extends WebpackConfiguration {
  devServer?: WebpackDevServerConfiguration;
}

const config: Configuration = {
  mode: 'development',
  // No regular entry points. The remote container entry is handled by ConsoleRemotePlugin.
  entry: {},
  context: path.resolve(__dirname, 'src'),
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: '[name]-bundle.js',
    chunkFilename: '[name]-chunk.js',
    assetModuleFilename: 'static/media/[name].[hash][ext]'
  },
  resolve: {
    alias: {
      // Redirect to the editor.api entry point so @monaco-editor/react uses the bundled
      // monaco-editor instead of fetching it from cdn.jsdelivr.net at runtime. See
      // src/openshift/utils/MonacoSetup.ts for the matching loader/worker configuration.
      'monaco-editor$': path.resolve(__dirname, 'node_modules/monaco-editor/esm/vs/editor/editor.api.js'),
      // monaco-editor 0.56+ package exports do not expose these deep ESM paths correctly.
      'monaco-editor/esm/vs/languages/definitions/yaml/register.js': path.resolve(
        __dirname,
        'node_modules/monaco-editor/esm/vs/languages/definitions/yaml/register.js'
      ),
      'monaco-editor/esm/vs/editor/editor.worker.js': path.resolve(
        __dirname,
        'node_modules/monaco-editor/esm/vs/editor/editor.worker.js'
      )
    },
    extensions: ['.ts', '.tsx', '.js', '.jsx'],
    // tsconfig.json intentionally omits baseUrl (deprecated in TS 6.0, removed in TS 7.0), but
    // tsconfig-paths-webpack-plugin still requires one to resolve the "paths" entries below, so
    // it's supplied here as a plugin option instead of reintroducing it into tsconfig.json.
    plugins: [new TsconfigPathsPlugin({ baseUrl: __dirname })]
  },
  module: {
    rules: [
      {
        test: /\.(ts|tsx)$/,
        exclude: /node_modules/,
        use: [
          {
            loader: 'swc-loader',
            options: {
              jsc: {
                target: 'es2022',
                parser: { syntax: 'typescript', tsx: true },
                transform: { react: { runtime: 'automatic' } }
              }
            }
          }
        ]
      },
      {
        test: /\.s[ac]ss$/,
        use: [
          'style-loader',
          {
            loader: 'css-loader',
            options: {
              modules: {
                localIdentName: process.env.CSS_PREFIX + '_[hash:base64:5]'
              }
            }
          },
          {
            loader: 'sass-loader',
            options: {
              sassOptions: {
                charset: false
              }
            }
          }
        ]
      },
      {
        test: /\.css$/,
        use: ['style-loader', 'css-loader']
      },
      {
        test: /\.(png|jpg|jpeg|gif|woff2?|ttf|eot|otf)(\?.*$|$)/,
        type: 'asset/resource'
      },
      {
        test: /\.(svg)$/,
        use: ['@svgr/webpack', 'file-loader']
      },
      {
        test: /\.m?js/,
        resolve: {
          fullySpecified: false
        }
      }
    ]
  },
  devServer: {
    static: './dist',
    port: 9001,
    // Allow bridge running in a container to connect to the plugin dev server.
    allowedHosts: 'all',
    client: {
      overlay: { warnings: false }
    },
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, PATCH, OPTIONS',
      'Access-Control-Allow-Headers': 'X-Requested-With, Content-Type, Authorization'
    },
    devMiddleware: {
      writeToDisk: true
    }
  },
  plugins: [
    new ConsoleRemotePlugin({
      pluginMetadata,
      extensions
    }),
    new MergeJsonWebpackPlugin({
      output: {
        groupBy: discoverLocales().map(locale => ({
          pattern: `**/locales/${locale}/translation.json`,
          fileName: `locales/${locale}/plugin__ossmconsole.json`
        }))
      },
      space: 2
    }),
    new DefinePlugin({
      'process.env.API_PROXY': JSON.stringify(process.env.API_PROXY),
      'process.env.CSS_PREFIX': JSON.stringify(process.env.CSS_PREFIX),
      'process.env.I18N_NAMESPACE': JSON.stringify(process.env.I18N_NAMESPACE)
    }),
    new NodePolyfillPlugin(),
    new ForkTsCheckerWebpackPlugin({
      typescript: {
        configFile: '../tsconfig.json',
        diagnosticOptions: {
          syntactic: true
        },
        mode: 'write-references'
      }
    })
  ],
  devtool: 'source-map',
  optimization: {
    chunkIds: 'named',
    minimize: false
  }
};

if (process.env.NODE_ENV === 'production') {
  config.mode = 'production';
  if (config.output) {
    config.output.filename = '[name]-bundle-[hash].min.js';
    config.output.chunkFilename = '[name]-chunk-[chunkhash].min.js';
  }
  if (config.optimization) {
    config.optimization.chunkIds = 'deterministic';
    config.optimization.minimize = true;
    config.optimization.minimizer = [
      new TerserPlugin({
        terserOptions: {
          keep_classnames: true,
          keep_fnames: true
        }
      })
    ];
  }
}

export default config;
