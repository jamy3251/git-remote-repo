#pragma once
#include "CoreMinimal.h"

class UMaterialInterface; class UMaterialInstanceDynamic; class UPointLightComponent; class AStaticMeshActor; class USoundBase; class USoundAttenuation;

/** 회색 상자 세계. 맵 파일에 손으로 놓지 않고 코드로 짓는다. 단위 cm, 주점은 x<0, 길은 x>0. */
namespace LLWorld
{
	struct FLand { float Length = 20000; bool bSites = false, bRing = false; };   // bSites: 등 세울 자리(G1), bRing: 첫 고리의 넓은 땅(G4)
	/** 등이 없는 길은 다녀올 때마다 휜다. From 앞쪽은 그대로다. */
	struct FBend { float From = 1e9f, Amp = 0; };
	extern FBend Bend;
	/** 나무와 갈대를 비울 길목(시작, 끝). 수레거미 날 방울까지 걸어갈 수 있게 한다. */
	extern TArray<TPair<FVector, FVector>> Clear;
	/** 등길의 끝은 언덕이다. 마지막 등에서 돌아보면 지나온 길이 내려다보인다. */
	float Height(float X);
	FVector Road(float Dist);                 // 길 가운데선
	FVector RoadSide(float Dist, float Off);  // 길에서 오른쪽(+Y)으로 벗어난 자리
	FVector TraySpot(); FVector HookSpot(); FVector StartSpot();
	FVector SeatOf(const FString& Who); FVector BowlOf(const FString& Who);

	struct FBuilt { TWeakObjectPtr<AActor> Door, Hook; TArray<TWeakObjectPtr<AActor>> Bowls; TWeakObjectPtr<UPointLightComponent> Fire;
		TArray<TWeakObjectPtr<AActor>> Land; TArray<TPair<TWeakObjectPtr<AActor>, FVector>> Sky; TWeakObjectPtr<AActor> Corona; TWeakObjectPtr<class ULightComponent> Fill; FLand Size; };
	FBuilt Build(UWorld* World, const FLand& Size = FLand());
	void LayLand(UWorld* World, FBuilt& B);   // 길, 갈대, 나무만 다시 깐다
	void MoveSky(const FBuilt& B, float X);   // 해와 거인은 걸어도 가까워지지 않는다
	void MoveSky2D(const FBuilt& B, const FVector& P);

	UMaterialInterface* Flat(FLinearColor Color, float Rough = 0.8f);
	UMaterialInterface* Glow(FLinearColor Color, bool bFog = true);
	AStaticMeshActor* Shape(UWorld* W, const TCHAR* Kind, FVector At, FVector SizeCm, UMaterialInterface* M, FRotator Rot = FRotator::ZeroRotator, bool bCollide = true);
	USoundBase* Sound(const FString& Name, bool bVoice = false);
	USoundAttenuation* Falloff(float Inner, float Outer);
	AActor* Instanced(UWorld* W, const TCHAR* Kind, UMaterialInterface* M, const TArray<FTransform>& T, bool bCollide, float Cull);
}
