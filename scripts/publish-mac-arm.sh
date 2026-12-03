#!/usr/bin/env bash

set -e

# Check node and yarn versions
YARN_VERSION=$(yarn --version)
if [ "$YARN_VERSION" != "1.22.22" ]; then
  echo "Incorrect yarn version: $YARN_VERSION"
  exit 1
fi

# Source secrets
source .env.publish

# Create folder for the publish build
cd ../
rm -rf build_publish
mkdir build_publish
cd build_publish

# Clone and cd into books
git clone https://github.com/codehamster69/books --depth 1
cd books


# Install Dependencies
yarn install

# Set .env and build
export GH_TOKEN=$GH_TOKEN &&
 export CSC_IDENTITY_AUTO_DISCOVERY=true &&
 export APPLE_ID=$APPLE_ID &&
 export APPLE_TEAM_ID=$APPLE_TEAM_ID &&
 export APPLE_APP_SPECIFIC_PASSWORD=$APPLE_APP_SPECIFIC_PASSWORD &&
 yarn build --mac --publish=always

cd ../books
