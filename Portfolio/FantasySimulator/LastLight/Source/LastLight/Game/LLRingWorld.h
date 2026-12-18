#pragma once
#include "CoreMinimal.h"

class UWorld; class AActor; class UPointLightComponent;

/**
 * 첫 고리의 땅(G4). 주점 문 앞 갈림목에서 길 넷이 800m씩 뻗고, 끝마다 구역 마을이 있다. 단위 cm.
 * 길 번호는 FLLRing 과 같다: 0 북쪽 종마루(-Y), 1 동쪽 버들밭(+X), 2 남쪽 여울 나루(+Y), 3 서쪽 바늘솔 숲(-X).
 */
namespace LLRingMap
{
	extern const FVector Cross;
	/** 북쪽 길 아홉째 등부터의 땅 흔들림(cm). 종이 울리면 0 으로 간다. */
	extern float Sway;

	FVector Road(int32 R, float D);               // 길 가운데선. D 는 갈림목부터 잰 길이
	FVector Tangent(int32 R, float D);
	FVector Side(int32 R, float D, float Off);    // 길을 따라 보며 오른쪽(+)으로 벗어난 자리
	FVector LampSpot(int32 R, int32 I);
	FVector StandSpot(int32 R, int32 I);          // 등을 세울 때 서는 자리
	float Yaw(int32 R, float D);
	/** 가장 가까운 길과 그 길에서의 거리. 길에서 너무 멀면 -1. */
	int32 Nearest(const FVector& P, float* OutD = nullptr, float* OutOff = nullptr);
	bool InTavern(const FVector& P);
	bool InForest(const FVector& P);

	FVector Gate(int32 R);                        // 마을 입구
	FVector Home(const FString& Who);             // 구역 사람이 낮에 서 있는 곳
	FVector Pen(); float PenHalf(); FVector PenDoor();
	bool InPen(const FVector& P);
	FVector Dock(); FVector FarDock();
	FVector Clearing();
	TArray<FVector> ForestPath();                 // 솔이가 걷는 길. 끝이 공터
	FVector BellAt();
	FVector Stall(int32 R);
	FVector Seat(int32 I);                        // 주점 안 자리. 단골 외의 사람
	FVector Rest(int32 I);                        // 돌아온 사람이 눕는 자리

	struct FBuilt
	{
		TArray<TWeakObjectPtr<AActor>> Stalls;     // 장날 천막. 길 번호 순
		TWeakObjectPtr<AActor> Bell;
		TArray<TWeakObjectPtr<AActor>> Birds;      // 나루 말뚝의 흉내새
	};
	void Build(UWorld* W, FBuilt& Out);
}
